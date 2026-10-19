import type { MessageEnvelope } from "./envelope";

export const OUTBOX_STORE = Symbol("OUTBOX_STORE");

/** A message waiting to be published. */
export interface OutboxRecord {
  id: string;
  exchange: string;
  routingKey: string;
  envelope: MessageEnvelope;
}

/** Records one relay pass holds; other relays skip them until it ends. */
export interface OutboxClaim {
  /** Oldest first. */
  records: OutboxRecord[];
  markSent(id: string, sentAt: Date): Promise<void>;
  /** Counts a failed attempt and returns the record's attempts so far. */
  markFailed(id: string, error: string): Promise<number>;
}

/**
 * Persistence for the outbox. `add` takes the caller's transaction, so the
 * message is committed or rolled back together with the domain change.
 */
export interface OutboxStore<Tx = unknown> {
  add(record: OutboxRecord, tx?: Tx): Promise<void>;
  /**
   * Claims up to `limit` unsent records that are due and have fewer than
   * `maxAttempts` failed attempts, and runs `work` on them. Records another
   * relay holds are skipped. The claim, and every mark made in it, ends when
   * `work` settles: committed if it resolves, rolled back if it throws.
   */
  claim(
    limit: number,
    maxAttempts: number,
    work: (claim: OutboxClaim) => Promise<void>,
  ): Promise<void>;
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
    where: { id: { in: string[] } };
    orderBy: Array<{ createdAt: "asc" } | { id: "asc" }>;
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
      | {
          attempts: { increment: number };
          lastError: string;
          lastAttemptAt: Date;
        };
  }): Promise<{ attempts: number }>;
  deleteMany(args: {
    where: { sentAt: { lt: Date } };
  }): Promise<{ count: number }>;
}

/** What the claim needs from a Prisma transaction client. */
export interface PrismaOutboxTransaction {
  outboxMessage: PrismaOutboxDelegate;
  $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
}

/** What the outbox needs from the service's `PrismaService`. */
export interface PrismaOutboxClient<Tx extends PrismaOutboxTransaction> {
  outboxMessage: PrismaOutboxDelegate;
  $transaction<R>(
    fn: (tx: Tx) => Promise<R>,
    options?: {
      maxWait?: number;
      timeout?: number;
      isolationLevel?: "ReadCommitted";
    },
  ): Promise<R>;
}

const MAX_ERROR_LENGTH = 1000;

/**
 * A failed record is retried `RETRY_BASE_SECONDS ^ attempts` seconds after its
 * last attempt: 4 s, 16 s, 64 s, 256 s, so five attempts span about 6 minutes,
 * enough for a consumer's queue to appear while its service deploys. Counted
 * from the attempt, not from creation, so a backlog that piled up during an
 * outage gets the same grace as a fresh message.
 */
const RETRY_BASE_SECONDS = 4;

/**
 * Long enough for a batch whose last publish waits out the publish timeout;
 * the relay stops a batch at the first such timeout.
 */
const CLAIM_TIMEOUT_MS = 60_000;

/**
 * An `OutboxStore` backed by the `OutboxMessage` Prisma model (see the README
 * for the model; the claim queries its `outbox_messages` table directly).
 *
 * The claim locks its rows with `FOR UPDATE SKIP LOCKED` in a READ COMMITTED
 * transaction: a second relay skips them instead of publishing them twice, and
 * no gap locks hold up domain transactions that enqueue meanwhile.
 */
export function prismaOutboxStore<Tx extends PrismaOutboxTransaction>(
  prisma: PrismaOutboxClient<Tx>,
): OutboxStore<Tx> {
  return {
    async add(record, tx) {
      await (tx ?? prisma).outboxMessage.create({
        data: {
          id: record.id,
          exchange: record.exchange,
          routingKey: record.routingKey,
          payload: record.envelope,
        },
      });
    },
    async claim(limit, maxAttempts, work) {
      await prisma.$transaction(
        async (tx) => {
          const now = new Date();
          const locked = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM outbox_messages
            WHERE sent_at IS NULL
              AND attempts < ${maxAttempts}
              AND (last_attempt_at IS NULL
                OR last_attempt_at <= DATE_SUB(${now}, INTERVAL POW(${RETRY_BASE_SECONDS}, attempts) SECOND))
            ORDER BY created_at, id
            LIMIT ${limit}
            FOR UPDATE SKIP LOCKED`;
          if (locked.length === 0) return;
          const rows = await tx.outboxMessage.findMany({
            where: { id: { in: locked.map((row) => row.id) } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          });
          await work({
            records: rows.map((row) => ({
              id: row.id,
              exchange: row.exchange,
              routingKey: row.routingKey,
              envelope: row.payload as MessageEnvelope,
            })),
            async markSent(id, sentAt) {
              await tx.outboxMessage.update({
                where: { id },
                data: { sentAt, lastError: null },
              });
            },
            async markFailed(id, error) {
              const row = await tx.outboxMessage.update({
                where: { id },
                data: {
                  attempts: { increment: 1 },
                  lastError: error.slice(0, MAX_ERROR_LENGTH),
                  lastAttemptAt: new Date(),
                },
              });
              return row.attempts;
            },
          });
        },
        { timeout: CLAIM_TIMEOUT_MS, isolationLevel: "ReadCommitted" },
      );
    },
    async pruneSent(before) {
      const { count } = await prisma.outboxMessage.deleteMany({
        where: { sentAt: { lt: before } },
      });
      return count;
    },
  };
}
