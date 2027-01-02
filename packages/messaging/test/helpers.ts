import type { ConsumeMessage } from "amqplib";
import type { AmqpConnect } from "../src/amqp-connection";
import type { MessageEnvelope } from "../src/envelope";
import type { IdempotencyStore } from "../src/idempotency-store";
import type { ResolvedMessagingOptions } from "../src/messaging-options";
import type {
  OutboxClaim,
  OutboxRecord,
  OutboxStore,
} from "../src/outbox-store";

export const OPTIONS: ResolvedMessagingOptions = {
  serviceName: "todos",
  source: "nexus-todos",
  url: "amqp://todos:secret@rabbitmq:5672/nexus",
  prefetch: 10,
  concurrency: 2,
};

type Consumer = (msg: ConsumeMessage | null) => void;

/** The raw amqplib channel a setup function receives. */
export function fakeRawChannel() {
  const consumers = new Map<string, Consumer>();
  const listeners = new Map<string, Array<(arg: unknown) => void>>();
  return {
    consumers,
    on: jest.fn((event: string, fn: (arg: unknown) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), fn]);
    }),
    emit(event: string, arg: unknown) {
      for (const fn of listeners.get(event) ?? []) fn(arg);
    },
    prefetch: jest.fn().mockResolvedValue(undefined),
    assertQueue: jest.fn().mockResolvedValue(undefined),
    bindQueue: jest.fn().mockResolvedValue(undefined),
    consume: jest.fn(async (queue: string, fn: Consumer) => {
      consumers.set(queue, fn);
    }),
    ack: jest.fn(),
    nack: jest.fn(),
    reject: jest.fn(),
  };
}
export type FakeRawChannel = ReturnType<typeof fakeRawChannel>;

/** A stand-in for amqp-connection-manager: setups run at once on `raw`. */
export function fakeBroker() {
  const raw = fakeRawChannel();
  const channels: Array<{
    name: string | undefined;
    publish: jest.Mock;
    addSetup: jest.Mock;
    close: jest.Mock;
  }> = [];
  const connection = {
    on: jest.fn(),
    isConnected: jest.fn().mockReturnValue(true),
    close: jest.fn().mockResolvedValue(undefined),
    createChannel: jest.fn(
      (opts: { name?: string; setup?: (c: unknown) => Promise<unknown> }) => {
        const channel = {
          name: opts.name,
          publish: jest.fn().mockResolvedValue(true),
          addSetup: jest.fn(async (fn: (c: unknown) => Promise<void>) =>
            fn(raw),
          ),
          close: jest.fn().mockResolvedValue(undefined),
        };
        void opts.setup?.(raw);
        channels.push(channel);
        return channel;
      },
    ),
  };
  const connect = jest.fn(() => connection) as unknown as AmqpConnect &
    jest.Mock;
  const channel = (name: string) => {
    const found = channels.find((c) => c.name === name);
    if (found === undefined) throw new Error(`no channel ${name}`);
    return found;
  };
  return { connect, connection, raw, channel };
}

export function delivery(
  envelope: unknown,
  properties: Record<string, unknown> = {},
  routingKey = (envelope as { type?: string } | null)?.type ?? "",
): ConsumeMessage {
  return {
    content: Buffer.from(
      typeof envelope === "string" ? envelope : JSON.stringify(envelope),
    ),
    fields: { routingKey } as ConsumeMessage["fields"],
    properties: {
      userId: "files",
      headers: {},
      ...properties,
    } as unknown as ConsumeMessage["properties"],
  };
}

export function envelope<T>(
  data: T,
  overrides: Partial<MessageEnvelope<T>> = {},
): MessageEnvelope<T> {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    type: "notifications.send",
    version: 1,
    occurredAt: "2026-09-30T12:00:00.000Z",
    source: "nexus-files",
    data,
    ...overrides,
  };
}

type MemoryOutboxRecord = OutboxRecord & {
  sentAt?: Date;
  error?: string;
  attempts: number;
  tx?: unknown;
};

/**
 * An outbox in memory. A claim rolls its marks back if `work` throws; the
 * retry delay is left out, so a refused record is due again at once.
 */
export class MemoryOutboxStore implements OutboxStore {
  records: MemoryOutboxRecord[] = [];
  /** Ids held by a running claim, like rows locked by another relay. */
  held = new Set<string>();
  add = jest.fn(async (record: OutboxRecord, tx?: unknown) => {
    // A record written in a transaction stays invisible until "commit".
    this.records.push({
      ...record,
      attempts: 0,
      ...(tx !== undefined ? { tx } : {}),
    });
  });
  markSent = jest.fn(async (id: string, sentAt: Date) => {
    this.find(id).sentAt = sentAt;
  });
  markFailed = jest.fn(async (id: string, error: string) => {
    const record = this.find(id);
    record.error = error;
    record.attempts += 1;
    return record.attempts;
  });
  claim = jest.fn(
    async (
      limit: number,
      maxAttempts: number,
      work: (claim: OutboxClaim) => Promise<void>,
    ) => {
      const batch = this.records
        .filter(
          (r) =>
            r.sentAt === undefined &&
            !("tx" in r) &&
            r.attempts < maxAttempts &&
            !this.held.has(r.id),
        )
        .slice(0, limit);
      const before = batch.map((r) => ({ ...r }));
      batch.forEach((r) => this.held.add(r.id));
      try {
        await work({
          records: batch.map(({ id, exchange, routingKey, envelope }) => ({
            id,
            exchange,
            routingKey,
            envelope,
          })),
          markSent: this.markSent,
          markFailed: this.markFailed,
        });
      } catch (err) {
        before.forEach((saved, i) => Object.assign(batch[i]!, saved));
        throw err;
      } finally {
        batch.forEach((r) => this.held.delete(r.id));
      }
    },
  );
  pruneSent = jest.fn(async () => 0);

  commit(): void {
    for (const r of this.records) delete r.tx;
  }

  private find(id: string) {
    const record = this.records.find((r) => r.id === id);
    if (record === undefined) throw new Error(`no record ${id}`);
    return record;
  }
}

/** Handled messages in memory; `work`'s writes are the test's own business. */
export class MemoryIdempotencyStore implements IdempotencyStore {
  processed = new Set<string>();
  readonly tx = { name: "tx" };
  once = jest.fn(
    async (
      id: string,
      consumer: string,
      work: (tx: unknown) => Promise<void>,
    ) => {
      const key = `${consumer}:${id}`;
      if (this.processed.has(key)) return false;
      await work(this.tx);
      this.processed.add(key);
      return true;
    },
  );
  prune = jest.fn(async () => 0);
}

/** Lets pending promise callbacks run. */
export const tick = () => new Promise((resolve) => setImmediate(resolve));

export { defaultConnect as defaultConnectForTests } from "../src/amqp-connection";
