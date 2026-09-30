import type { MessageEnvelope } from "./envelope";

export const OUTBOX_STORE = Symbol("OUTBOX_STORE");

/** A message waiting to be published. */
export interface OutboxRecord {
  id: string;
  exchange: string;
  routingKey: string;
  envelope: MessageEnvelope;
}

/**
 * Persistence for the outbox. `add` takes the caller's transaction, so the
 * message is committed or rolled back together with the domain change.
 */
export interface OutboxStore<Tx = unknown> {
  add(record: OutboxRecord, tx?: Tx): Promise<void>;
  /** Unsent records, oldest first. */
  pending(limit: number): Promise<OutboxRecord[]>;
  markSent(id: string, sentAt: Date): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
  /** Deletes records sent before `before`. Returns how many. */
  pruneSent(before: Date): Promise<number>;
}

/**
 * The slice of a Prisma model delegate the outbox uses. Written with method
 * syntax so a generated `prisma.outboxMessage` is assignable to it.
 */
export interface PrismaOutboxDelegate {
  create(args: {
    data: {
      id: string;
      exchange: string;
      routingKey: string;
      payload: object;
    };
  }): Promise<unknown>;
  findMany(args: {
    where: { sentAt: null };
    orderBy: { createdAt: "asc" };
    take: number;
  }): Promise<
    Array<{
      id: string;
      exchange: string;
      routingKey: string;
      payload: unknown;
    }>
  >;
  update(args: {
    where: { id: string };
    data:
      | { sentAt: Date; lastError: null }
      | { attempts: { increment: number }; lastError: string };
  }): Promise<unknown>;
  deleteMany(args: {
    where: { sentAt: { lt: Date } };
  }): Promise<{ count: number }>;
}

const MAX_ERROR_LENGTH = 1000;

/**
 * An `OutboxStore` backed by an `OutboxMessage` Prisma model (see the README
 * for the model). `delegate` picks the model from the transaction client when
 * there is one, e.g. `(tx) => (tx ?? prisma).outboxMessage`.
 */
export function prismaOutboxStore<Tx>(
  delegate: (tx?: Tx) => PrismaOutboxDelegate,
): OutboxStore<Tx> {
  return {
    async add(record, tx) {
      await delegate(tx).create({
        data: {
          id: record.id,
          exchange: record.exchange,
          routingKey: record.routingKey,
          payload: record.envelope,
        },
      });
    },
    async pending(limit) {
      const rows = await delegate().findMany({
        where: { sentAt: null },
        orderBy: { createdAt: "asc" },
        take: limit,
      });
      return rows.map((row) => ({
        id: row.id,
        exchange: row.exchange,
        routingKey: row.routingKey,
        envelope: row.payload as MessageEnvelope,
      }));
    },
    async markSent(id, sentAt) {
      await delegate().update({
        where: { id },
        data: { sentAt, lastError: null },
      });
    },
    async markFailed(id, error) {
      await delegate().update({
        where: { id },
        data: {
          attempts: { increment: 1 },
          lastError: error.slice(0, MAX_ERROR_LENGTH),
        },
      });
    },
    async pruneSent(before) {
      const { count } = await delegate().deleteMany({
        where: { sentAt: { lt: before } },
      });
      return count;
    },
  };
}
