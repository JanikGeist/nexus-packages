import { prismaIdempotencyStore } from "../src/idempotency-store";
import { prismaOutboxStore } from "../src/outbox-store";
import { envelope } from "./helpers";

function delegate() {
  return {
    create: jest.fn().mockResolvedValue({}),
    findMany: jest.fn().mockResolvedValue([]),
    findUnique: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue({}),
    upsert: jest.fn().mockResolvedValue({}),
    deleteMany: jest.fn().mockResolvedValue({ count: 3 }),
  };
}

describe("prismaOutboxStore", () => {
  it("writes through the transaction client when there is one", async () => {
    const base = delegate();
    const inTx = delegate();
    const tx = { outboxMessage: inTx };
    const store = prismaOutboxStore<typeof tx>(
      (t) => (t ?? { outboxMessage: base }).outboxMessage,
    );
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

  it("reads pending rows oldest first and maps the payload back", async () => {
    const base = delegate();
    const env = envelope({});
    base.findMany.mockResolvedValue([
      {
        id: env.id,
        exchange: "nexus.events",
        routingKey: "x.y.z",
        payload: env,
      },
    ]);
    const store = prismaOutboxStore(() => base);

    expect(await store.pending(50)).toEqual([
      {
        id: env.id,
        exchange: "nexus.events",
        routingKey: "x.y.z",
        envelope: env,
      },
    ]);
    expect(base.findMany).toHaveBeenCalledWith({
      where: { sentAt: null },
      orderBy: { createdAt: "asc" },
      take: 50,
    });
  });

  it("marks rows sent or failed and prunes sent ones", async () => {
    const base = delegate();
    const store = prismaOutboxStore(() => base);
    const at = new Date();

    await store.markSent("a", at);
    await store.markFailed("b", "x".repeat(2000));
    const pruned = await store.pruneSent(at);

    expect(base.update).toHaveBeenCalledWith({
      where: { id: "a" },
      data: { sentAt: at, lastError: null },
    });
    const failed = base.update.mock.calls[1][0];
    expect(failed.data.attempts).toEqual({ increment: 1 });
    expect(failed.data.lastError).toHaveLength(1000);
    expect(base.deleteMany).toHaveBeenCalledWith({
      where: { sentAt: { lt: at } },
    });
    expect(pruned).toBe(3);
  });
});

describe("prismaIdempotencyStore", () => {
  it("checks, records and prunes on the composite key", async () => {
    const base = delegate();
    const store = prismaIdempotencyStore(() => base);
    const key = { messageId_consumer: { messageId: "m", consumer: "q" } };

    expect(await store.seen("m", "q")).toBe(false);
    base.findUnique.mockResolvedValueOnce({});
    expect(await store.seen("m", "q")).toBe(true);
    await store.record("m", "q");
    const before = new Date();
    expect(await store.prune(before)).toBe(3);

    expect(base.findUnique).toHaveBeenCalledWith({ where: key });
    expect(base.upsert).toHaveBeenCalledWith({
      where: key,
      create: { messageId: "m", consumer: "q" },
      update: {},
    });
    expect(base.deleteMany).toHaveBeenCalledWith({
      where: { processedAt: { lt: before } },
    });
  });
});
