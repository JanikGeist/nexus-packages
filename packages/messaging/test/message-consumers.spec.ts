import { Logger } from "@nestjs/common";
import { AmqpConnection } from "../src/amqp-connection";
import { PoisonMessageError } from "../src/envelope";
import type { ConsumerDefinition } from "../src/message-consumers";
import { MessageConsumers } from "../src/message-consumers";
import {
  MemoryIdempotencyStore,
  OPTIONS,
  delivery,
  envelope,
  fakeBroker,
  tick,
} from "./helpers";

const QUEUE = "todos.cleanup";

async function setup(
  definition: Partial<ConsumerDefinition<unknown>> = {},
  withStore = true,
) {
  const store = withStore ? new MemoryIdempotencyStore() : undefined;
  const broker = fakeBroker();
  const consumers = new MessageConsumers(
    OPTIONS,
    new AmqpConnection(OPTIONS, broker.connect),
    store,
  );
  const handle = jest.fn().mockResolvedValue(undefined);
  await consumers.register({
    purpose: "cleanup",
    bindings: [{ exchange: "nexus.events", routingKey: "user.user.deleted" }],
    handle,
    ...definition,
  });
  const deliver = async (msg: ReturnType<typeof delivery>) => {
    broker.raw.consumers.get(QUEUE)?.(msg);
    await tick();
    await tick();
  };
  return { broker, consumers, handle, deliver, raw: broker.raw, store };
}

describe("MessageConsumers", () => {
  it("declares the quorum queue, its parking queue and the bindings", async () => {
    const { raw } = await setup();

    expect(raw.assertQueue).toHaveBeenCalledWith("todos.cleanup.dlq", {
      durable: true,
      arguments: { "x-queue-type": "quorum" },
    });
    expect(raw.bindQueue).toHaveBeenCalledWith(
      "todos.cleanup.dlq",
      "nexus.dlx",
      "todos.cleanup",
    );
    expect(raw.assertQueue).toHaveBeenCalledWith("todos.cleanup", {
      durable: true,
      arguments: {
        "x-queue-type": "quorum",
        "x-delivery-limit": 5,
        "x-dead-letter-exchange": "nexus.dlx",
        "x-dead-letter-routing-key": "todos.cleanup",
      },
    });
    expect(raw.bindQueue).toHaveBeenCalledWith(
      "todos.cleanup",
      "nexus.events",
      "user.user.deleted",
    );
    expect(raw.consume).toHaveBeenCalledWith(
      "todos.cleanup",
      expect.any(Function),
    );
  });

  it("hands a valid message to the handler, records it and acks", async () => {
    const { deliver, handle, raw, store } = await setup();
    const env = envelope({ userId: "u1" });
    const msg = delivery(env, { headers: { "x-delivery-count": 2 } });

    await deliver(msg);

    expect(handle).toHaveBeenCalledWith({
      envelope: env,
      data: { userId: "u1" },
      caller: "files",
      previousDeliveries: 2,
      tx: store?.tx,
      afterCommit: expect.any(Function),
    });
    expect(store?.once).toHaveBeenCalledWith(
      env.id,
      QUEUE,
      expect.any(Function),
    );
    expect(store?.processed.has(`${QUEUE}:${env.id}`)).toBe(true);
    expect(raw.ack).toHaveBeenCalledWith(msg);
  });

  it("acks a duplicate without handling it again", async () => {
    const { deliver, handle, raw } = await setup();
    const env = envelope({});

    await deliver(delivery(env));
    await deliver(delivery(env));

    expect(handle).toHaveBeenCalledTimes(1);
    expect(raw.ack).toHaveBeenCalledTimes(2);
  });

  it("requeues when the handler throws", async () => {
    const { deliver, handle, raw, store } = await setup();
    handle.mockRejectedValueOnce(new Error("db down"));
    const msg = delivery(envelope({}));

    await deliver(msg);

    expect(raw.nack).toHaveBeenCalledWith(msg, false, true);
    expect(store?.processed.size).toBe(0);
  });

  it("runs after-commit steps once the message is handled and acked", async () => {
    const { deliver, handle, raw } = await setup();
    const steps: string[] = [];
    raw.ack.mockImplementation(() => steps.push("ack"));
    handle.mockImplementation(async ({ afterCommit }) => {
      afterCommit(() => steps.push("first"));
      afterCommit(async () => {
        throw new Error("stream gone");
      });
      afterCommit(() => steps.push("third"));
      steps.push("handled");
    });
    const error = jest.spyOn(Logger.prototype, "error").mockImplementation();

    await deliver(delivery(envelope({})));

    expect(steps).toEqual(["handled", "ack", "first", "third"]);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("after-commit step"),
    );
    error.mockRestore();
  });

  it("skips after-commit steps when the handler fails", async () => {
    const { deliver, handle } = await setup();
    const step = jest.fn();
    handle.mockImplementation(async ({ afterCommit }) => {
      afterCommit(step);
      throw new Error("db down");
    });

    await deliver(delivery(envelope({})));

    expect(step).not.toHaveBeenCalled();
  });

  it("parks a message whose envelope type is not the routing key it came by", async () => {
    const { deliver, handle, raw } = await setup();
    const msg = delivery(
      envelope({}, { type: "user.user.deleted" }),
      {},
      "notifications.send",
    );

    await deliver(msg);

    expect(handle).not.toHaveBeenCalled();
    expect(raw.nack).toHaveBeenCalledWith(msg, false, false);
  });

  it("handles at most `concurrency` messages at a time across queues", async () => {
    const { broker, consumers, handle, raw } = await setup();
    const other = jest.fn().mockResolvedValue(undefined);
    await consumers.register({
      purpose: "other",
      bindings: [],
      handle: other,
    });
    const releases: Array<() => void> = [];
    const blocking = () =>
      new Promise<void>((resolve) => releases.push(resolve));
    handle.mockImplementation(blocking);
    other.mockImplementation(blocking);

    const ids = ["a", "b", "c"].map(
      (c) => `${c.repeat(8)}-1111-4111-8111-111111111111`,
    );
    broker.raw.consumers.get(QUEUE)?.(delivery(envelope({}, { id: ids[0] })));
    broker.raw.consumers.get(QUEUE)?.(delivery(envelope({}, { id: ids[1] })));
    broker.raw.consumers.get("todos.other")?.(
      delivery(envelope({}, { id: ids[2] })),
    );
    await tick();
    await tick();
    expect(handle.mock.calls.length + other.mock.calls.length).toBe(2);

    releases.shift()?.();
    await tick();
    await tick();
    await tick();
    expect(handle.mock.calls.length + other.mock.calls.length).toBe(3);
    releases.forEach((release) => release());
    await tick();
    await tick();
    expect(raw.ack).toHaveBeenCalledTimes(3);
  });

  it("counts deliveries the way RabbitMQ 4 does: the first plus 5 retries", async () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const { deliver, handle } = await setup();
    handle.mockRejectedValue(new Error("db down"));

    await deliver(delivery(envelope({})));
    await deliver(
      delivery(envelope({}), { headers: { "x-delivery-count": 5 } }),
    );

    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringContaining("failed (delivery 1/6): db down"),
      expect.stringContaining("failed (delivery 6/6): db down"),
    ]);
    warn.mockRestore();
  });

  it("parks a message the handler marks as poison", async () => {
    const { deliver, handle, raw } = await setup();
    handle.mockRejectedValueOnce(new PoisonMessageError("unknown recipient"));
    const msg = delivery(envelope({}));

    await deliver(msg);

    expect(raw.nack).toHaveBeenCalledWith(msg, false, false);
  });

  it("parks data that fails validation, without calling the handler", async () => {
    const validate = jest.fn(() => {
      throw new Error("recipientUserId must be a UUID");
    });
    const { deliver, handle, raw } = await setup({ validate });
    const msg = delivery(envelope({ bad: true }));

    await deliver(msg);

    expect(handle).not.toHaveBeenCalled();
    expect(raw.nack).toHaveBeenCalledWith(msg, false, false);
  });

  it("passes validated data to the handler", async () => {
    const { deliver, handle } = await setup({
      validate: (data) => ({ ...(data as object), checked: true }),
    });

    await deliver(delivery(envelope({ a: 1 })));

    expect(handle.mock.calls[0][0].data).toEqual({ a: 1, checked: true });
  });

  it.each([
    ["an unparseable body", delivery("{nope")],
    ["no user_id", delivery(envelope({}), { userId: undefined })],
  ])("parks a message with %s", async (_, msg) => {
    const { deliver, handle, raw } = await setup();

    await deliver(msg);

    expect(handle).not.toHaveBeenCalled();
    expect(raw.nack).toHaveBeenCalledWith(msg, false, false);
  });

  it("survives settling on a channel that has closed", async () => {
    const { deliver, raw } = await setup();
    raw.ack.mockImplementationOnce(() => {
      throw new Error("Channel closed");
    });

    await expect(deliver(delivery(envelope({})))).resolves.toBeUndefined();
  });

  it("logs instead of failing the boot when the broker refuses the setup", async () => {
    const broker = fakeBroker();
    broker.raw.assertQueue.mockRejectedValueOnce(new Error("ACCESS_REFUSED"));
    const consumers = new MessageConsumers(
      OPTIONS,
      new AmqpConnection(OPTIONS, broker.connect),
      new MemoryIdempotencyStore(),
    );

    await expect(
      consumers.register({
        purpose: "cleanup",
        bindings: [],
        handle: jest.fn(),
      }),
    ).resolves.toBeUndefined();
    expect(broker.raw.consume).not.toHaveBeenCalled();
  });

  it("refuses a second consumer for the same queue", async () => {
    const { consumers } = await setup();
    await expect(
      consumers.register({
        purpose: "cleanup",
        bindings: [],
        handle: jest.fn(),
      }),
    ).rejects.toThrow("already registered");
  });

  it("refuses consumers without an idempotency store", async () => {
    await expect(setup({}, false)).rejects.toThrow("idempotency store");
  });
});
