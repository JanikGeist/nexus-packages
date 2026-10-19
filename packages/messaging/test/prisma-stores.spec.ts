import { prismaIdempotencyStore } from "../src/idempotency-store";
import { prismaOutboxStore } from "../src/outbox-store";
import { envelope } from "./helpers";

function outboxDelegate() {
  return {
    create: jest.fn().mockResolvedValue({}),
    findMany: jest.fn().mockResolvedValue([]),
    update: jest.fn().mockResolvedValue({ attempts: 1 }),
    deleteMany: jest.fn().mockResolvedValue({ count: 3 }),
  };
}

/** A Prisma client whose interactive transaction runs on `tx`. */
function prismaWith<B extends object, Tx>(base: B, tx: Tx) {
  const $transaction = jest.fn(async (fn: (t: Tx) => Promise<unknown>) =>
    fn(tx),
  ) as jest.Mock &
    (<R>(fn: (t: Tx) => Promise<R>, options?: object) => Promise<R>);
  return { ...base, $transaction };
}

describe("prismaOutboxStore", () => {
  function setup() {
    const base = outboxDelegate();
    const inTx = outboxDelegate();
    const tx = {
      outboxMessage: inTx,
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const prisma = prismaWith({ outboxMessage: base }, tx);
    return { base, inTx, tx, prisma, store: prismaOutboxStore(prisma) };
  }

  it("writes through the caller's transaction when there is one", async () => {
    const { base, inTx, tx, store } = setup();
    const env = envelope({ n: 1 });

    await store.add(
      {
        id: env.id,
        exchange: "nexus.commands",
        routingKey: "notifications.send",
        envelope: env,
      },
      tx,
    );

    expect(base.create).not.toHaveBeenCalled();
    expect(inTx.create).toHaveBeenCalledWith({
      data: {
        id: env.id,
        exchange: "nexus.commands",
        routingKey: "notifications.send",
        payload: env,
      },
    });
  });

  it("locks due rows with SKIP LOCKED in a READ COMMITTED transaction", async () => {
    const { tx, prisma, store } = setup();

    await store.claim(50, 5, jest.fn());

    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 60_000,
      isolationLevel: "ReadCommitted",
    });
    const [strings, ...values] = tx.$queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const sql = strings.join("?").replace(/\s+/g, " ");
    expect(sql).toContain("WHERE sent_at IS NULL AND attempts < ?");
    // Backs off from the last attempt, not from creation.
    expect(sql).toContain(
      "AND (last_attempt_at IS NULL OR last_attempt_at <= DATE_SUB(?, INTERVAL POW(?, attempts) SECOND))",
    );
    expect(sql).toContain("LIMIT ? FOR UPDATE SKIP LOCKED");
    expect(values).toEqual([5, expect.any(Date), 4, 50]);
  });

  it("runs nothing when no row is due", async () => {
    const { store } = setup();
    const work = jest.fn();

    await store.claim(50, 5, work);

    expect(work).not.toHaveBeenCalled();
  });

  it("hands the locked rows over oldest first and marks them in the claim", async () => {
    const { inTx, tx, store } = setup();
    const env = envelope({});
    tx.$queryRaw.mockResolvedValue([{ id: env.id }]);
    inTx.findMany.mockResolvedValue([
      {
        id: env.id,
        exchange: "nexus.events",
        routingKey: "x.y.z",
        payload: env,
      },
    ]);
    inTx.update.mockResolvedValueOnce({}).mockResolvedValueOnce({
      attempts: 3,
    });
    const at = new Date();
    let attempts = 0;

    await store.claim(50, 5, async (claim) => {
      expect(claim.records).toEqual([
        {
          id: env.id,
          exchange: "nexus.events",
          routingKey: "x.y.z",
          envelope: env,
        },
      ]);
      await claim.markSent("a", at);
      attempts = await claim.markFailed("b", "x".repeat(2000));
    });

    expect(inTx.findMany).toHaveBeenCalledWith({
      where: { id: { in: [env.id] } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    expect(inTx.update).toHaveBeenCalledWith({
      where: { id: "a" },
      data: { sentAt: at, lastError: null },
    });
    const failed = inTx.update.mock.calls[1][0];
    expect(failed.data.attempts).toEqual({ increment: 1 });
    expect(failed.data.lastAttemptAt).toBeInstanceOf(Date);
    expect(failed.data.lastError).toHaveLength(1000);
    expect(attempts).toBe(3);
  });

  it("prunes sent rows", async () => {
    const { base, store } = setup();
    const at = new Date();

    expect(await store.pruneSent(at)).toBe(3);
    expect(base.deleteMany).toHaveBeenCalledWith({
      where: { sentAt: { lt: at } },
    });
  });
});

describe("prismaIdempotencyStore", () => {
  function setup() {
    const tx = { processedMessage: { create: jest.fn() } };
    const deleteMany = jest.fn().mockResolvedValue({ count: 3 });
    const prisma = prismaWith({ processedMessage: { deleteMany } }, tx);
    return {
      tx,
      deleteMany,
      prisma,
      store: prismaIdempotencyStore(prisma),
    };
  }

  it("records the message first and runs the work in the same transaction", async () => {
    const { tx, prisma, store } = setup();
    const work = jest.fn().mockResolvedValue(undefined);

    expect(await store.once("m", "q", work)).toBe(true);

    expect(tx.processedMessage.create).toHaveBeenCalledWith({
      data: { messageId: "m", consumer: "q" },
    });
    expect(work).toHaveBeenCalledWith(tx);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 30_000,
      maxWait: 10_000,
    });
  });

  it("skips the work for a message already recorded", async () => {
    const { tx, store } = setup();
    tx.processedMessage.create.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );
    const work = jest.fn();

    expect(await store.once("m", "q", work)).toBe(false);
    expect(work).not.toHaveBeenCalled();
  });

  it("fails on any other database error, and when the work fails", async () => {
    const { tx, store } = setup();
    tx.processedMessage.create.mockRejectedValueOnce(new Error("db gone"));
    await expect(store.once("m", "q", jest.fn())).rejects.toThrow("db gone");

    await expect(
      store.once("m", "q", jest.fn().mockRejectedValue(new Error("handler"))),
    ).rejects.toThrow("handler");
  });

  it("prunes on processedAt", async () => {
    const { deleteMany, store } = setup();
    const before = new Date();

    expect(await store.prune(before)).toBe(3);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { processedAt: { lt: before } },
    });
  });
});
