import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from "@nestjs/common";
import type { Channel, ConsumeMessage } from "amqplib";
import { AmqpConnection } from "./amqp-connection";
import type { MessageEnvelope } from "./envelope";
import { PoisonMessageError, parseEnvelope } from "./envelope";
import type { IdempotencyStore } from "./idempotency-store";
import { IDEMPOTENCY_STORE } from "./idempotency-store";
import type { ResolvedMessagingOptions } from "./messaging-options";
import {
  DEAD_LETTER_EXCHANGE,
  DELIVERY_LIMIT,
  MAX_DELIVERIES,
  MESSAGING_OPTIONS,
} from "./messaging-options";

const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const KEEP_PROCESSED_MS = 14 * 24 * 60 * 60 * 1000;

export interface Binding {
  /** `nexus.events` or `nexus.commands`. */
  exchange: string;
  /** Topic pattern for events (`files.file.*`), exact key for commands. */
  routingKey: string;
}

export interface ReceivedMessage<T, Tx = unknown> {
  envelope: MessageEnvelope<T>;
  /** Validated `envelope.data`. */
  data: T;
  /** The publisher's broker user (AMQP `user_id`), verified by the broker. */
  caller: string;
  /** How many times this message was delivered before, from `x-delivery-count`. */
  previousDeliveries: number;
  /**
   * The transaction that records the message as handled. Write through it:
   * the writes and the record commit together, or roll back together and the
   * message is redelivered.
   */
  tx: Tx;
  /**
   * Runs `fn` once the transaction has committed and the message is acked,
   * e.g. to tell open streams about what the handler changed. Never runs if
   * the handler fails; an error in `fn` is logged and changes nothing.
   */
  afterCommit(fn: () => void | Promise<void>): void;
}

export interface ConsumerDefinition<T, Tx = unknown> {
  /** The queue is `<serviceName>.<purpose>`, its parking queue `<queue>.dlq`. */
  purpose: string;
  bindings: Binding[];
  /**
   * Turns `envelope.data` into `T`, or throws. A `PoisonMessageError` (or any
   * error thrown here) sends the message straight to the parking queue.
   */
  validate?: (data: unknown, envelope: MessageEnvelope) => T | Promise<T>;
  /**
   * Handles one message inside its transaction (`message.tx`). Throwing
   * rolls back and redelivers it; after the queue's delivery limit it is
   * parked in the DLQ. Throw `PoisonMessageError` to park it now. Side effects
   * outside the database (an HTTP call, a push) may run again on redelivery.
   */
  handle: (message: ReceivedMessage<T, Tx>) => Promise<void>;
}

/**
 * Declares a consumer's quorum queue, its parking queue and bindings, and
 * consumes it. Declarations are re-run on every reconnect.
 *
 * Every message is handled in one database transaction that also records it
 * as handled, so a redelivered message is handled once. Each such transaction
 * holds a pooled connection, so at most `concurrency` messages are handled at
 * a time across all of the service's queues; the rest wait unacknowledged.
 */
@Injectable()
export class MessageConsumers
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger("messaging");
  private readonly queues = new Set<string>();
  private pruneTimer?: NodeJS.Timeout;
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    @Inject(MESSAGING_OPTIONS)
    private readonly options: ResolvedMessagingOptions,
    private readonly amqp: AmqpConnection,
    @Optional()
    @Inject(IDEMPOTENCY_STORE)
    private readonly idempotency?: IdempotencyStore,
  ) {}

  onApplicationBootstrap(): void {
    if (this.idempotency === undefined) return;
    this.pruneTimer = setInterval(() => void this.prune(), PRUNE_INTERVAL_MS);
    this.pruneTimer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.pruneTimer);
  }

  /** Call from `onModuleInit` of the module that handles the messages. */
  async register<T, Tx = unknown>(
    definition: ConsumerDefinition<T, Tx>,
  ): Promise<void> {
    const queue = `${this.options.serviceName}.${definition.purpose}`;
    if (this.queues.has(queue)) {
      throw new Error(`a consumer for ${queue} is already registered`);
    }
    if (this.idempotency === undefined) {
      throw new Error(
        "consumers need an idempotency store; pass `idempotency` to MessagingModule.forRoot",
      );
    }
    this.queues.add(queue);

    // Runs now if connected, and again after every reconnect. A failure here
    // (e.g. a refused declaration) closes the channel, which reconnects and
    // retries, so it is logged instead of failing the boot.
    await this.amqp.consumeChannel
      .addSetup(async (channel: Channel) => {
        await declareQueue(channel, queue, definition.bindings);
        await channel.consume(queue, (msg) => {
          if (msg === null) {
            this.logger.warn(
              `consumer for ${queue} was cancelled by the broker`,
            );
            return;
          }
          void this.dispatch(channel, queue, definition, msg);
        });
        this.logger.log(`consuming ${queue}`);
      })
      .catch((err: unknown) =>
        this.logger.error(`could not set up ${queue}: ${message(err)}`),
      );
  }

  private async dispatch<T, Tx>(
    channel: Channel,
    queue: string,
    definition: ConsumerDefinition<T, Tx>,
    msg: ConsumeMessage,
  ): Promise<void> {
    await this.acquire();
    try {
      await this.process(channel, queue, definition, msg);
    } finally {
      this.release();
    }
  }

  private async process<T, Tx>(
    channel: Channel,
    queue: string,
    definition: ConsumerDefinition<T, Tx>,
    msg: ConsumeMessage,
  ): Promise<void> {
    const store = this.idempotency as IdempotencyStore<Tx>;
    const messageId = msg.properties.messageId as string | undefined;
    let envelope: MessageEnvelope | undefined;
    try {
      const caller = msg.properties.userId as string | undefined;
      if (caller === undefined || caller === "") {
        throw new PoisonMessageError("message has no user_id");
      }
      envelope = parseEnvelope(msg.content);
      if (envelope.type !== msg.fields.routingKey) {
        // A publisher may only use routing keys it is allowed to, but the
        // body could claim another type; handle what the broker routed.
        throw new PoisonMessageError(
          `envelope type ${envelope.type} does not match routing key ${msg.fields.routingKey}`,
        );
      }
      let data: T;
      try {
        data = definition.validate
          ? await definition.validate(envelope.data, envelope)
          : (envelope.data as T);
      } catch (err) {
        throw err instanceof PoisonMessageError
          ? err
          : new PoisonMessageError(`invalid data: ${message(err)}`);
      }
      const received = envelope as MessageEnvelope<T>;
      const committed: Array<() => void | Promise<void>> = [];
      await store.once(envelope.id, queue, (tx) => {
        // A retried transaction starts over: only its own callbacks count.
        committed.length = 0;
        return definition.handle({
          envelope: received,
          data,
          caller,
          previousDeliveries: deliveryCount(msg),
          tx,
          afterCommit: (fn) => committed.push(fn),
        });
      });
      this.settle(() => channel.ack(msg));
      for (const fn of committed) {
        try {
          await fn();
        } catch (err) {
          this.logger.error(
            `${queue}: after-commit step for ${envelope.id} failed: ${message(err)}`,
          );
        }
      }
    } catch (err) {
      const id = envelope?.id ?? messageId ?? "?";
      if (err instanceof PoisonMessageError) {
        this.logger.error(`${queue}: parked ${id}: ${err.message}`);
        this.settle(() => channel.nack(msg, false, false));
        return;
      }
      const delivery = deliveryCount(msg) + 1;
      this.logger.warn(
        `${queue}: ${id} failed (delivery ${delivery}/${MAX_DELIVERIES}): ${message(err)}`,
      );
      this.settle(() => channel.nack(msg, false, true));
    }
  }

  private async acquire(): Promise<void> {
    if (this.active < this.options.concurrency) {
      this.active += 1;
      return;
    }
    // The slot is handed over by `release`, so `active` stays the same.
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next !== undefined) next();
    else this.active -= 1;
  }

  /**
   * Acks or nacks on the channel the message came in on. If that channel has
   * closed since, the broker already requeued the message; nothing to do.
   */
  private settle(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.logger.warn(`could not settle a delivery: ${message(err)}`);
    }
  }

  private async prune(): Promise<void> {
    try {
      await this.idempotency?.prune(new Date(Date.now() - KEEP_PROCESSED_MS));
    } catch (err) {
      this.logger.error(`processed-message prune failed: ${message(err)}`);
    }
  }
}

/**
 * The queue and its parking queue. Rejected and over-limit messages are
 * dead-lettered to `nexus.dlx` with the queue's name as routing key, which is
 * what the parking queue is bound to.
 */
export async function declareQueue(
  channel: Channel,
  queue: string,
  bindings: Binding[],
): Promise<void> {
  const parking = `${queue}.dlq`;
  await channel.assertQueue(parking, {
    durable: true,
    arguments: { "x-queue-type": "quorum" },
  });
  await channel.bindQueue(parking, DEAD_LETTER_EXCHANGE, queue);
  await channel.assertQueue(queue, {
    durable: true,
    arguments: {
      "x-queue-type": "quorum",
      "x-delivery-limit": DELIVERY_LIMIT,
      "x-dead-letter-exchange": DEAD_LETTER_EXCHANGE,
      "x-dead-letter-routing-key": queue,
    },
  });
  for (const binding of bindings) {
    await channel.bindQueue(queue, binding.exchange, binding.routingKey);
  }
}

function deliveryCount(msg: ConsumeMessage): number {
  const value: unknown = msg.properties.headers?.["x-delivery-count"];
  return typeof value === "number" ? value : 0;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
