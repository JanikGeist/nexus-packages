import { AmqpConnection, PublishRejectedError } from "../src/amqp-connection";
import { MessagePublisher } from "../src/message-publisher";
import { OutboxService } from "../src/outbox.service";
import { Logger } from "@nestjs/common";
import {
  OUTBOX_MAX_ATTEMPTS,
  PRUNE_FIRST_DELAY_MS,
  RELAY_MAX_INTERVAL_MS,
} from "../src/outbox.service";
import { MemoryOutboxStore, OPTIONS, fakeBroker, tick } from "./helpers";

function setup(withStore = true) {
  const store = withStore ? new MemoryOutboxStore() : undefined;
  const broker = fakeBroker();
  const publisher = new MessagePublisher(
    OPTIONS,
    new AmqpConnection(OPTIONS, broker.connect),
  );
  const outbox = new OutboxService(publisher, store);
  return {
    outbox,
    store,
    broker,
    publish: broker.channel("publish").publish,
  };
}

describe("OutboxService", () => {
  afterEach(() => jest.useRealTimers());

  it("stores a command and publishes it right away without a transaction", async () => {
    const { outbox, store, publish } = setup();

    const envelope = await outbox.enqueueCommand("notifications.send", {
      n: 1,
    });
    await outbox.flush();

    expect(store?.add).toHaveBeenCalledWith(
      {
        id: envelope.id,
        exchange: "nexus.commands",
        routingKey: "notifications.send",
        envelope,
      },
      undefined,
    );
    expect(publish).toHaveBeenCalledTimes(1);
    expect(store?.records[0]?.sentAt).toBeInstanceOf(Date);
  });

  it("writes into the caller's transaction and publishes after commit", async () => {
    const { outbox, store, publish } = setup();
    const tx = { name: "tx" };

    await outbox.enqueueEvent("todos.todo.deleted", { id: "t" }, { tx });
    await tick();
    expect(store?.add.mock.calls[0]?.[1]).toBe(tx);
    expect(publish).not.toHaveBeenCalled();

    store?.commit();
    await outbox.flush();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0][0]).toBe("nexus.events");
  });

  it("stops when the broker fails, counting nothing, and resumes in order", async () => {
    const { outbox, store, publish } = setup();
    const tx = {};
    await outbox.enqueueCommand("notifications.send", { n: 1 }, { tx });
    await outbox.enqueueCommand("notifications.send", { n: 2 }, { tx });
    store?.commit();
    publish.mockRejectedValueOnce(new Error("timeout"));

    await outbox.flush();

    expect(publish).toHaveBeenCalledTimes(1);
    expect(store?.markFailed).not.toHaveBeenCalled();
    expect(store?.records.every((r) => r.sentAt === undefined)).toBe(true);

    await outbox.flush();
    expect(publish).toHaveBeenCalledTimes(3);
    const sent = publish.mock.calls
      .slice(1)
      .map((c) => JSON.parse((c[2] as Buffer).toString()).data.n);
    expect(sent).toEqual([1, 2]);
  });

  it("skips a message the broker refuses and parks it after 5 attempts", async () => {
    const error = jest.spyOn(Logger.prototype, "error").mockImplementation();
    const { outbox, store, publish } = setup();
    const tx = {};
    await outbox.enqueueCommand("nobody.listens", { n: 1 }, { tx });
    await outbox.enqueueCommand("notifications.send", { n: 2 }, { tx });
    store?.commit();
    publish.mockImplementation(async (_exchange: string, key: string) => {
      if (key === "nobody.listens") {
        throw new PublishRejectedError("unroutable", "no queue is bound");
      }
      return true;
    });

    await outbox.flush();
    expect(store?.records[0]?.attempts).toBe(1);
    expect(store?.records[1]?.sentAt).toBeInstanceOf(Date);

    for (let i = 0; i < 6; i += 1) await outbox.flush();

    expect(store?.records[0]?.attempts).toBe(OUTBOX_MAX_ATTEMPTS);
    expect(store?.records[0]?.sentAt).toBeUndefined();
    // Parked: the sixth pass no longer tries it.
    expect(
      publish.mock.calls.filter((c) => c[1] === "nobody.listens"),
    ).toHaveLength(OUTBOX_MAX_ATTEMPTS);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("parked nobody.listens"),
    );
    error.mockRestore();
  });

  it("does not claim anything while the broker is disconnected", async () => {
    const { outbox, store, broker } = setup();
    broker.connection.isConnected.mockReturnValue(false);

    await outbox.flush();

    expect(store?.claim).not.toHaveBeenCalled();
  });

  it("republishes a message it could not mark as sent, without throwing", async () => {
    const { outbox, store, publish } = setup();
    const tx = {};
    await outbox.enqueueCommand("notifications.send", {}, { tx });
    store?.commit();
    store?.markSent.mockRejectedValueOnce(new Error("db gone"));

    await expect(outbox.flush()).resolves.toBeUndefined();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(store?.records[0]?.sentAt).toBeUndefined();

    await outbox.flush();
    expect(publish).toHaveBeenCalledTimes(2);
    expect(store?.records[0]?.sentAt).toBeInstanceOf(Date);
  });

  it("runs one flush at a time and repeats it if asked meanwhile", async () => {
    const { outbox, store } = setup();
    await outbox.flush();
    const first = outbox.flush();
    const second = outbox.flush();
    expect(second).toBe(first);
    await first;
    await tick();
    expect(store?.claim.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("relays a second after boot and stops on shutdown", async () => {
    jest.useFakeTimers();
    const { outbox, store } = setup();
    outbox.onApplicationBootstrap();

    jest.advanceTimersByTime(1000);
    expect(store?.claim).toHaveBeenCalledTimes(1);

    await outbox.onApplicationShutdown();
    jest.advanceTimersByTime(5000);
    expect(store?.claim).toHaveBeenCalledTimes(1);
  });

  /** Runs the timers due in `ms` and lets the relay pass they start finish. */
  async function advance(ms: number): Promise<void> {
    await jest.advanceTimersByTimeAsync(ms);
  }

  it("backs off while idle, doubling up to the maximum", async () => {
    jest.useFakeTimers();
    const { outbox, store } = setup();
    outbox.onApplicationBootstrap();

    await advance(1000);
    expect(store?.claim).toHaveBeenCalledTimes(1);
    await advance(1999);
    expect(store?.claim).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(store?.claim).toHaveBeenCalledTimes(2);
    await advance(4000);
    expect(store?.claim).toHaveBeenCalledTimes(3);

    // 8 s, 16 s, then capped.
    await advance(8000 + 16_000);
    expect(store?.claim).toHaveBeenCalledTimes(5);
    await advance(RELAY_MAX_INTERVAL_MS - 1);
    expect(store?.claim).toHaveBeenCalledTimes(5);
    await advance(1);
    expect(store?.claim).toHaveBeenCalledTimes(6);
    await advance(RELAY_MAX_INTERVAL_MS);
    expect(store?.claim).toHaveBeenCalledTimes(7);

    await outbox.onApplicationShutdown();
  });

  it("polls again a second after an enqueue in a transaction, then stays quick while there is work", async () => {
    jest.useFakeTimers();
    const { outbox, store, publish } = setup();
    outbox.onApplicationBootstrap();
    await advance(1000 + 2000 + 4000 + 8000);
    expect(store?.claim).toHaveBeenCalledTimes(4);

    const tx = {};
    await outbox.enqueueCommand("notifications.send", {}, { tx });
    store?.commit();
    await advance(1000);
    expect(store?.claim).toHaveBeenCalledTimes(5);
    expect(publish).toHaveBeenCalledTimes(1);

    // That pass found work, so the next poll is a second later too.
    await advance(1000);
    expect(store?.claim).toHaveBeenCalledTimes(6);

    await outbox.onApplicationShutdown();
  });

  it("keeps polling every second while the broker is down, without claiming", async () => {
    jest.useFakeTimers();
    const { outbox, store, broker } = setup();
    broker.connection.isConnected.mockReturnValue(false);
    outbox.onApplicationBootstrap();
    await advance(5000);
    expect(store?.claim).not.toHaveBeenCalled();

    broker.connection.isConnected.mockReturnValue(true);
    await advance(1000);
    expect(store?.claim).toHaveBeenCalledTimes(1);

    await outbox.onApplicationShutdown();
  });

  it("prunes sent messages shortly after boot, then daily", async () => {
    jest.useFakeTimers();
    const { outbox, store } = setup();
    outbox.onApplicationBootstrap();

    await advance(PRUNE_FIRST_DELAY_MS - 1);
    expect(store?.pruneSent).not.toHaveBeenCalled();
    await advance(1);
    expect(store?.pruneSent).toHaveBeenCalledTimes(1);
    await advance(24 * 60 * 60 * 1000);
    expect(store?.pruneSent).toHaveBeenCalledTimes(2);

    await outbox.onApplicationShutdown();
    await advance(24 * 60 * 60 * 1000);
    expect(store?.pruneSent).toHaveBeenCalledTimes(2);
  });

  it("refuses to enqueue without a store", async () => {
    const { outbox } = setup(false);
    await expect(
      outbox.enqueueCommand("notifications.send", {}),
    ).rejects.toThrow("the outbox has no store");
  });
});
