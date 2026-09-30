export const IDEMPOTENCY_STORE = Symbol("IDEMPOTENCY_STORE");

/** Remembers which messages a consumer has already handled. */
export interface IdempotencyStore {
  seen(messageId: string, consumer: string): Promise<boolean>;
  record(messageId: string, consumer: string): Promise<void>;
  /** Forgets entries processed before `before`. Returns how many. */
  prune(before: Date): Promise<number>;
}

/** The slice of a Prisma model delegate the idempotency store uses. */
export interface PrismaProcessedMessageDelegate {
  findUnique(args: {
    where: { messageId_consumer: { messageId: string; consumer: string } };
  }): Promise<unknown>;
  upsert(args: {
    where: { messageId_consumer: { messageId: string; consumer: string } };
    create: { messageId: string; consumer: string };
    update: Record<string, never>;
  }): Promise<unknown>;
  deleteMany(args: {
    where: { processedAt: { lt: Date } };
  }): Promise<{ count: number }>;
}

/**
 * An `IdempotencyStore` backed by a `ProcessedMessage` Prisma model with a
 * composite id on (messageId, consumer); see the README.
 */
export function prismaIdempotencyStore(
  delegate: () => PrismaProcessedMessageDelegate,
): IdempotencyStore {
  return {
    async seen(messageId, consumer) {
      const row = await delegate().findUnique({
        where: { messageId_consumer: { messageId, consumer } },
      });
      return row !== null;
    },
    async record(messageId, consumer) {
      await delegate().upsert({
        where: { messageId_consumer: { messageId, consumer } },
        create: { messageId, consumer },
        update: {},
      });
    },
    async prune(before) {
      const { count } = await delegate().deleteMany({
        where: { processedAt: { lt: before } },
      });
      return count;
    },
  };
}
