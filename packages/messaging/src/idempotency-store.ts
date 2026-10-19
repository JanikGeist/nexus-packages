export const IDEMPOTENCY_STORE = Symbol("IDEMPOTENCY_STORE");

/** Remembers which messages a consumer has already handled. */
export interface IdempotencyStore<Tx = unknown> {
  /**
   * Records that `consumer` handled `messageId` and runs `work` in the same
   * transaction, so the record and `work`'s writes commit or roll back
   * together. Resolves `false` without running `work` if the message was
   * already recorded; a concurrent delivery of the same message waits for
   * the first one's outcome.
   */
  once(
    messageId: string,
    consumer: string,
    work: (tx: Tx) => Promise<void>,
  ): Promise<boolean>;
  /** Forgets entries processed before `before`. Returns how many. */
  prune(before: Date): Promise<number>;
}

/** What the store needs from a Prisma transaction client. */
export interface PrismaIdempotencyTransaction {
  processedMessage: {
    create(args: {
      data: { messageId: string; consumer: string };
    }): Promise<unknown>;
  };
}

/** What the store needs from the service's `PrismaService`. */
export interface PrismaIdempotencyClient<
  Tx extends PrismaIdempotencyTransaction,
> {
  processedMessage: {
    deleteMany(args: {
      where: { processedAt: { lt: Date } };
    }): Promise<{ count: number }>;
  };
  $transaction<R>(
    fn: (tx: Tx) => Promise<R>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<R>;
}

/**
 * How long one message's transaction may run, handler included. Past it,
 * Prisma rolls it back and the message is redelivered.
 */
const HANDLE_TIMEOUT_MS = 30_000;
const MAX_WAIT_MS = 10_000;

/** Prisma's error code for a unique constraint violation. */
const UNIQUE_VIOLATION = "P2002";

/**
 * An `IdempotencyStore` backed by a `ProcessedMessage` Prisma model with a
 * composite id on (messageId, consumer); see the README. The row is inserted
 * first: a duplicate key means the message was handled already.
 */
export function prismaIdempotencyStore<Tx extends PrismaIdempotencyTransaction>(
  prisma: PrismaIdempotencyClient<Tx>,
): IdempotencyStore<Tx> {
  return {
    once(messageId, consumer, work) {
      return prisma.$transaction(
        async (tx) => {
          try {
            await tx.processedMessage.create({
              data: { messageId, consumer },
            });
          } catch (err) {
            if ((err as { code?: unknown } | null)?.code === UNIQUE_VIOLATION) {
              return false;
            }
            throw err;
          }
          await work(tx);
          return true;
        },
        { timeout: HANDLE_TIMEOUT_MS, maxWait: MAX_WAIT_MS },
      );
    },
    async prune(before) {
      const { count } = await prisma.processedMessage.deleteMany({
        where: { processedAt: { lt: before } },
      });
      return count;
    },
  };
}
