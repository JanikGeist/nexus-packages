import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from "@nestjs/common";
import type { Channel, ConsumeMessage } from "amqplib";
import type { Options } from "amqplib";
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
const RETRY_PUBLISH_TIMEOUT_MS = 10_000;
/** Retries a message has been through its retry queue (set by this package only). */
export const RETRIES_HEADER = "x-nexus-retries";
/** The original publisher of a retried message, whose `user_id` the copy can't carry. */
export const CALLER_HEADER = "x-nexus-caller";
/** The routing key a retried message first came by; the copy comes back by `<queue>.due`. */
export const ROUTING_KEY_HEADER = "x-nexus-routing-key";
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
  /**
   * How many times this message was delivered before: `x-delivery-count`,
   * plus the rounds it went through the retry queue.
   */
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

export interface RetryOptions {
  /** How long a failed message waits before it is delivered again. */
  delayMs: number;
}

export interface ConsumerDefinition<T, Tx = unknown> {
  /** The queue is `<serviceName>.<purpose>`, its parking queue `<queue>.dlq`. */
  purpose: string;
  bindings: Binding[];
  /**
   * Delayed retry. Without it, a failed message is requeued at once and comes
   * straight back. With it, the message waits `delayMs` in the retry queue
   * `<queue>.retry` and is then dead-lettered back, so a failing dependency
   * doesn't keep the consumer busy with the same messages. Either way it is
   * parked after `MAX_DELIVERIES` deliveries.
   */
  retry?: RetryOptions;
  /**
   * Turns `envelope.data` into `T`, or throws. A `PoisonMessageError` (or any
   * error thrown here) sends the message straight to the parking queue.
   */
  validate?: (data: unknown, envelope: MessageEnvelope) => T | Promise<T>;
  /**
   * Handles one message inside its transaction (`message.tx`). Throwing
   * rolls back and redelivers it (at once, or after `retry.delayMs`); after
   * `MAX_DELIVERIES` deliveries it is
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
    const delay = definition.retry?.delayMs;
    if (delay !== undefined && (!Number.isInteger(delay) || delay < 1)) {
      throw new Error(`${queue}: retry.delayMs must be a positive integer`);
    }
    this.queues.add(queue);

    // Runs now if connected, and again after every reconnect. A failure here
    // (e.g. a refused declaration) closes the channel, which reconnects and
    // retries, so it is logged instead of failing the boot.
    await this.amqp.consumeChannel
      .addSetup(async (channel: Channel) => {
        await declareQueue(
          channel,
          queue,
          definition.bindings,
          definition.retry !== undefined,
        );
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
    const retried = this.retryState(msg);
    const caller =
      retried?.caller ?? (msg.properties.userId as string | undefined);
    const previousDeliveries = (retried?.retries ?? 0) + deliveryCount(msg);
    const routingKey = retried?.routingKey ?? msg.fields.routingKey;
    let envelope: MessageEnvelope | undefined;
    try {
      if (caller === undefined || caller === "") {
        throw new PoisonMessageError("message has no user_id");
      }
      envelope = parseEnvelope(msg.content);
      if (envelope.type !== routingKey) {
        // A publisher may only use routing keys it is allowed to, but the
        // body could claim another type; handle what the broker routed.
        throw new PoisonMessageError(
          `envelope type ${envelope.type} does not match routing key ${routingKey}`,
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
          previousDeliveries,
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
      const delivery = previousDeliveries + 1;
      this.logger.warn(
        `${queue}: ${id} failed (delivery ${delivery}/${MAX_DELIVERIES}): ${message(err)}`,
      );
      if (definition.retry === undefined) {
        this.settle(() => requeue(channel, msg));
        return;
      }
      if (delivery >= MAX_DELIVERIES) {
        this.logger.error(
          `${queue}: parked ${id} after ${delivery} deliveries`,
        );
        this.settle(() => channel.nack(msg, false, false));
        return;
      }
      await this.retryLater(channel, queue, msg, {
        caller: caller ?? "",
        routingKey,
        retries: delivery,
        delayMs: definition.retry.delayMs,
        id,
      });
    }
  }

  /**
   * A copy of a retried message is published by this service, so its
   * `user_id` is ours; the original caller and routing key travel in headers. Only a
   * message whose broker-checked `user_id` is this service is trusted to
   * carry one: nobody else can publish as us.
   */
  private retryState(
    msg: ConsumeMessage,
  ): { caller: string; retries: number; routingKey: string } | undefined {
    if (msg.properties.userId !== this.options.serviceName) return undefined;
    const headers = msg.properties.headers ?? {};
    const caller: unknown = headers[CALLER_HEADER];
    const retries: unknown = headers[RETRIES_HEADER];
    const routingKey: unknown = headers[ROUTING_KEY_HEADER];
    if (
      typeof caller !== "string" ||
      typeof retries !== "number" ||
      typeof routingKey !== "string"
    ) {
      return undefined;
    }
    return { caller, retries, routingKey };
  }

  /**
   * Publishes a copy into `<queue>.retry` with a per-message TTL; when it
   * expires the broker dead-letters it back into the queue. The original is
   * acked only once the broker confirmed the copy, so a failed publish falls
   * back to an immediate requeue and nothing is lost.
   */
  private async retryLater(
    channel: Channel,
    queue: string,
    msg: ConsumeMessage,
    retry: {
      caller: string;
      routingKey: string;
      retries: number;
      delayMs: number;
      id: string;
    },
  ): Promise<void> {
    const props = msg.properties;
    // Broker headers (x-delivery-count, x-death, …) describe the old copy.
    const headers = Object.fromEntries(
      Object.entries(props.headers ?? {}).filter(([k]) => !k.startsWith("x-")),
    );
    const options: Options.Publish & { messageId: string; timeout: number } = {
      messageId: (props.messageId as string | undefined) ?? retry.id,
      userId: this.options.serviceName,
      persistent: true,
      mandatory: true,
      expiration: String(retry.delayMs),
      headers: {
        ...headers,
        [RETRIES_HEADER]: retry.retries,
        [CALLER_HEADER]: retry.caller,
        [ROUTING_KEY_HEADER]: retry.routingKey,
      },
      timeout: RETRY_PUBLISH_TIMEOUT_MS,
    };
    for (const key of [
      "appId",
      "type",
      "contentType",
      "contentEncoding",
      "correlationId",
      "timestamp",
    ] as const) {
      const value: unknown = props[key];
      if (value !== undefined) Object.assign(options, { [key]: value });
    }
    try {
      await this.amqp.publish(
        DEAD_LETTER_EXCHANGE,
        retryQueueName(queue),
        msg.content,
        options,
      );
    } catch (err) {
      this.logger.warn(
        `${queue}: could not delay the retry of ${retry.id}, requeueing it: ${message(err)}`,
      );
      this.settle(() => requeue(channel, msg));
      return;
    }
    this.settle(() => channel.ack(msg));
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
   * Acks, nacks or rejects on the channel the message came in on. If that channel has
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
  withRetry = false,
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
  if (withRetry) await declareRetryQueue(channel, queue);
}

/** `<queue>.retry`, where a failed message waits before it is delivered again. */
export function retryQueueName(queue: string): string {
  return `${queue}.retry`;
}

/**
 * The retry queue holds copies until their per-message TTL expires, then
 * dead-letters them to `nexus.dlx` as `<queue>.due`, which the queue itself is
 * bound to. Everything goes through `nexus.dlx`, the one exchange outside its
 * own namespace a service may write to.
 */
async function declareRetryQueue(channel: Channel, queue: string) {
  const retry = retryQueueName(queue);
  const due = `${queue}.due`;
  await channel.assertQueue(retry, {
    durable: true,
    arguments: {
      "x-queue-type": "quorum",
      "x-dead-letter-exchange": DEAD_LETTER_EXCHANGE,
      "x-dead-letter-routing-key": due,
    },
  });
  await channel.bindQueue(retry, DEAD_LETTER_EXCHANGE, retry);
  await channel.bindQueue(queue, DEAD_LETTER_EXCHANGE, due);
}

/**
 * Gives a failed message back to its queue with basic.reject: since RabbitMQ
 * 4.3 a basic.nack no longer counts towards `x-delivery-limit`, so a message
 * that keeps failing would be redelivered forever instead of being parked.
 */
function requeue(channel: Channel, msg: ConsumeMessage): void {
  channel.reject(msg, true);
}

function deliveryCount(msg: ConsumeMessage): number {
  const value: unknown = msg.properties.headers?.["x-delivery-count"];
  return typeof value === "number" ? value : 0;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
