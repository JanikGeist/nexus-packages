import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from "@nestjs/common";
import { PublishRejectedError } from "./amqp-connection";
import type { EnvelopeOptions, MessageEnvelope } from "./envelope";
import type { Destination } from "./message-publisher";
import { MessagePublisher, commandDestination } from "./message-publisher";
import type { OutboxClaim, OutboxRecord, OutboxStore } from "./outbox-store";
import { OUTBOX_STORE } from "./outbox-store";

const RELAY_INTERVAL_MS = 1000;
const BATCH_SIZE = 50;
/** A record the broker refused this many times is parked: never sent again. */
export const OUTBOX_MAX_ATTEMPTS = 5;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const KEEP_SENT_MS = 7 * 24 * 60 * 60 * 1000;

export interface EnqueueOptions<Tx = unknown> extends EnvelopeOptions {
  /** The domain transaction to write the message in. */
  tx?: Tx;
}

/**
 * Transactional outbox. `enqueueEvent` / `enqueueCommand` write the message to
 * the service's database, inside the caller's transaction when one is passed;
 * a relay publishes pending messages every second and after each enqueue.
 * Messages survive broker outages and restarts and go out oldest first.
 *
 * A failure of the broker itself (unreachable, publish timeout) stops the pass
 * and counts nothing, so an outage never parks a message. A message the broker
 * refuses (`PublishRejectedError`: an unroutable command, a nack) counts an
 * attempt and the pass moves on; it is retried with a growing delay and
 * parked after `OUTBOX_MAX_ATTEMPTS`, logged as an error and kept in the table.
 */
@Injectable()
export class OutboxService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger("messaging");
  private relayTimer?: NodeJS.Timeout;
  private pruneTimer?: NodeJS.Timeout;
  private flushing?: Promise<void>;
  private again = false;

  constructor(
    private readonly publisher: MessagePublisher,
    @Optional() @Inject(OUTBOX_STORE) private readonly store?: OutboxStore,
  ) {}

  onApplicationBootstrap(): void {
    if (this.store === undefined) return;
    this.relayTimer = setInterval(() => void this.flush(), RELAY_INTERVAL_MS);
    this.pruneTimer = setInterval(() => void this.prune(), PRUNE_INTERVAL_MS);
    this.relayTimer.unref();
    this.pruneTimer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.relayTimer);
    clearInterval(this.pruneTimer);
    await this.flushing;
  }

  async enqueueEvent<T, Tx = unknown>(
    type: string,
    data: T,
    options: EnqueueOptions<Tx> = {},
  ): Promise<MessageEnvelope<T>> {
    const envelope = this.publisher.event(type, data, options);
    await this.add(this.publisher.eventDestination(type), envelope, options.tx);
    return envelope;
  }

  async enqueueCommand<T, Tx = unknown>(
    routingKey: string,
    data: T,
    options: EnqueueOptions<Tx> = {},
  ): Promise<MessageEnvelope<T>> {
    const envelope = this.publisher.command(routingKey, data, options);
    await this.add(commandDestination(routingKey), envelope, options.tx);
    return envelope;
  }

  /**
   * Publishes pending messages until none are left or the broker fails. Only
   * one pass runs at a time in this process; another instance's relay skips
   * the rows this one holds.
   */
  flush(): Promise<void> {
    if (this.flushing !== undefined) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = this.drain().finally(() => {
      this.flushing = undefined;
      if (this.again) {
        this.again = false;
        void this.flush();
      }
    });
    return this.flushing;
  }

  private async add(
    destination: Destination,
    envelope: MessageEnvelope,
    tx: unknown,
  ): Promise<void> {
    const store = this.requireStore();
    await store.add({ id: envelope.id, ...destination, envelope }, tx);
    // Without a transaction the row is visible now. Inside one it isn't until
    // the caller commits, and the next relay tick picks it up.
    if (tx === undefined) void this.flush();
  }

  private async drain(): Promise<void> {
    const store = this.requireStore();
    for (;;) {
      if (!this.publisher.isConnected()) return;
      let claimed = 0;
      let brokerFailed = false;
      try {
        await store.claim(BATCH_SIZE, OUTBOX_MAX_ATTEMPTS, async (claim) => {
          claimed = claim.records.length;
          for (const record of claim.records) {
            try {
              await this.publisher.send(record, record.envelope);
            } catch (err) {
              if (!(err instanceof PublishRejectedError)) {
                this.logger.warn(
                  `outbox publish of ${record.routingKey} ${record.id} failed, retrying: ${message(err)}`,
                );
                brokerFailed = true;
                return;
              }
              await this.rejected(claim, record, err);
              continue;
            }
            // If this throws, the claim rolls back and the batch goes out
            // again on the next tick; consumers drop duplicates by their id.
            await claim.markSent(record.id, new Date());
          }
        });
      } catch (err) {
        this.logger.error(`outbox relay failed: ${message(err)}`);
        return;
      }
      if (brokerFailed || claimed < BATCH_SIZE) return;
    }
  }

  private async rejected(
    claim: OutboxClaim,
    record: OutboxRecord,
    err: PublishRejectedError,
  ): Promise<void> {
    const attempts = await claim.markFailed(record.id, err.message);
    if (attempts >= OUTBOX_MAX_ATTEMPTS) {
      this.logger.error(
        `outbox: parked ${record.routingKey} ${record.id} after ${attempts} attempts: ${err.message}`,
      );
    } else {
      this.logger.warn(
        `outbox publish of ${record.routingKey} ${record.id} refused (attempt ${attempts}/${OUTBOX_MAX_ATTEMPTS}): ${err.message}`,
      );
    }
  }

  private async prune(): Promise<void> {
    try {
      const count = await this.requireStore().pruneSent(
        new Date(Date.now() - KEEP_SENT_MS),
      );
      if (count > 0) this.logger.log(`outbox: pruned ${count} sent messages`);
    } catch (err) {
      this.logger.error(`outbox prune failed: ${message(err)}`);
    }
  }

  private requireStore(): OutboxStore {
    if (this.store === undefined) {
      throw new Error(
        "the outbox has no store; pass `outbox` to MessagingModule.forRoot",
      );
    }
    return this.store;
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
