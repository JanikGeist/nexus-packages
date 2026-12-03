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

/** The relay polls this often while there is work, and right after an enqueue. */
export const RELAY_MIN_INTERVAL_MS = 1000;
/** Idle polls back off (doubling) up to this interval. */
export const RELAY_MAX_INTERVAL_MS = 30_000;
const BATCH_SIZE = 50;
/** A record the broker refused this many times is parked: never sent again. */
export const OUTBOX_MAX_ATTEMPTS = 5;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
/**
 * The first prune runs this long after boot, so a service deployed more often
 * than daily still prunes.
 */
export const PRUNE_FIRST_DELAY_MS = 60_000;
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
 *
 * The relay polls every `RELAY_MIN_INTERVAL_MS` while it finds work; each idle
 * poll doubles the wait up to `RELAY_MAX_INTERVAL_MS`, and any enqueue brings
 * it back to the minimum, so a message written in a transaction still goes
 * out about a second after its commit. Sent messages are pruned shortly after
 * boot and then daily.
 */
@Injectable()
export class OutboxService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger("messaging");
  private relayTimer?: NodeJS.Timeout;
  private relayDelay = RELAY_MIN_INTERVAL_MS;
  private pruneTimer?: NodeJS.Timeout;
  private running = false;
  private flushing?: Promise<void>;
  private again = false;
  /** Whether a pass since the last relay tick claimed anything or couldn't look. */
  private busy = false;

  constructor(
    private readonly publisher: MessagePublisher,
    @Optional() @Inject(OUTBOX_STORE) private readonly store?: OutboxStore,
  ) {}

  onApplicationBootstrap(): void {
    if (this.store === undefined) return;
    this.running = true;
    this.scheduleRelay(RELAY_MIN_INTERVAL_MS);
    this.pruneTimer = setTimeout(() => {
      void this.prune();
      this.pruneTimer = setInterval(() => void this.prune(), PRUNE_INTERVAL_MS);
      this.pruneTimer.unref();
    }, PRUNE_FIRST_DELAY_MS);
    this.pruneTimer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    clearTimeout(this.relayTimer);
    // Clears the first prune's timeout as well as the daily interval.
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

  private scheduleRelay(delay: number): void {
    clearTimeout(this.relayTimer);
    if (!this.running) return;
    this.relayDelay = delay;
    this.relayTimer = setTimeout(() => void this.relayTick(), delay);
    this.relayTimer.unref();
  }

  private async relayTick(): Promise<void> {
    this.busy = false;
    await this.flush();
    this.scheduleRelay(
      this.busy
        ? RELAY_MIN_INTERVAL_MS
        : Math.min(this.relayDelay * 2, RELAY_MAX_INTERVAL_MS),
    );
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
    else if (this.relayDelay > RELAY_MIN_INTERVAL_MS) {
      this.scheduleRelay(RELAY_MIN_INTERVAL_MS);
    }
  }

  private async drain(): Promise<void> {
    const store = this.requireStore();
    for (;;) {
      if (!this.publisher.isConnected()) {
        // Nothing was looked at; stay quick so a reconnect is noticed soon
        // (no database query is made while disconnected).
        this.busy = true;
        return;
      }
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
      if (claimed > 0) this.busy = true;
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
