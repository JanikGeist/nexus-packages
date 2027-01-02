import { createTestBroker, type TestBroker } from "../../testing/src";
import { AmqpConnection, PublishRejectedError } from "../src/amqp-connection";
import { createEnvelope } from "../src/envelope";
import { MessageConsumers } from "../src/message-consumers";
import { MessagePublisher } from "../src/message-publisher";
import type { ResolvedMessagingOptions } from "../src/messaging-options";
import { MAX_DELIVERIES } from "../src/messaging-options";
import { OUTBOX_MAX_ATTEMPTS, OutboxService } from "../src/outbox.service";
import {
  MemoryIdempotencyStore,
  MemoryOutboxStore,
  defaultConnectForTests,
} from "./helpers";

describe("publishing against a real RabbitMQ", () => {
  let broker: TestBroker;
  let amqp: AmqpConnection;
  let publisher: MessagePublisher;

  beforeAll(async () => {
    broker = await createTestBroker();
    const options: ResolvedMessagingOptions = {
      serviceName: "todos",
      source: "nexus-todos",
      url: await broker.urlFor("todos"),
      prefetch: 10,
      concurrency: 2,
    };
    amqp = new AmqpConnection(options, defaultConnectForTests);
    await amqp.publishChannel.waitForConnect();
    publisher = new MessagePublisher(options, amqp);
  });

  afterAll(async () => {
    await amqp.onApplicationShutdown();
    await broker.close();
  });

  it("delivers a command a queue is bound for", async () => {
    const probe = await broker.probe("nexus.commands", "notifications.send");

    const sent = await publisher.sendCommand("notifications.send", { n: 1 });

    await expect(probe.next()).resolves.toMatchObject({
      messageId: sent.id,
      userId: "todos",
    });
    await probe.close();
  });

  it("rejects a command no queue is bound for as unroutable", async () => {
    const sent = publisher.sendCommand("nobody.listens", {});

    await expect(sent).rejects.toBeInstanceOf(PublishRejectedError);
    await expect(sent).rejects.toMatchObject({ reason: "unroutable" });
  });

  it("publishes an event nobody subscribes to without complaint", async () => {
    await expect(
      publisher.publishEvent("todos.todo.archived", {}),
    ).resolves.toBeDefined();
  });

  it("parks an unroutable command in the outbox while the others flow", async () => {
    const store = new MemoryOutboxStore();
    const outbox = new OutboxService(publisher, store);
    const probe = await broker.probe("nexus.commands", "notifications.send");
    const tx = {};
    await outbox.enqueueCommand("nobody.listens", { n: 1 }, { tx });
    await outbox.enqueueCommand("notifications.send", { n: 2 }, { tx });
    store.commit();

    for (let i = 0; i < OUTBOX_MAX_ATTEMPTS + 1; i += 1) await outbox.flush();

    await expect(probe.next()).resolves.toMatchObject({
      body: expect.objectContaining({ data: { n: 2 } }),
    });
    await probe.expectNone();
    expect(store.records[0]).toMatchObject({
      attempts: OUTBOX_MAX_ATTEMPTS,
      error: expect.stringContaining("no queue is bound"),
    });
    expect(store.records[0]?.sentAt).toBeUndefined();
    expect(store.records[1]?.sentAt).toBeInstanceOf(Date);
    await probe.close();
  });
});

describe("delayed retry against a real RabbitMQ", () => {
  const DELAY_MS = 300;
  let broker: TestBroker;
  let amqp: AmqpConnection;
  let consumers: MessageConsumers;

  beforeAll(async () => {
    broker = await createTestBroker();
    const options: ResolvedMessagingOptions = {
      serviceName: "todos",
      source: "nexus-todos",
      url: await broker.urlFor("todos"),
      prefetch: 10,
      concurrency: 2,
    };
    amqp = new AmqpConnection(options, defaultConnectForTests);
    await amqp.publishChannel.waitForConnect();
    await amqp.consumeChannel.waitForConnect();
    consumers = new MessageConsumers(
      options,
      amqp,
      new MemoryIdempotencyStore(),
    );
  });

  afterAll(async () => {
    await amqp.onApplicationShutdown();
    await broker.close();
  });

  async function until(
    check: () => boolean | Promise<boolean>,
    timeoutMs = 10_000,
  ) {
    const end = Date.now() + timeoutMs;
    while (!(await check())) {
      if (Date.now() > end) throw new Error("timed out");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it("delivers a failed message again after the delay, with its caller", async () => {
    const calls: Array<{ at: number; caller: string; previous: number }> = [];
    await consumers.register({
      purpose: "flaky",
      bindings: [{ exchange: "nexus.commands", routingKey: "todos.flaky" }],
      retry: { delayMs: DELAY_MS },
      handle: async ({ caller, previousDeliveries }) => {
        calls.push({ at: Date.now(), caller, previous: previousDeliveries });
        if (calls.length === 1) throw new Error("not yet");
      },
    });
    const env = createEnvelope("todos.flaky", { n: 1 }, "nexus-files");

    await broker.publishAs("files", "nexus.commands", "todos.flaky", env);
    await until(() => calls.length === 2);

    expect(calls.map(({ caller, previous }) => ({ caller, previous }))).toEqual(
      [
        { caller: "files", previous: 0 },
        { caller: "files", previous: 1 },
      ],
    );
    expect(calls[1]!.at - calls[0]!.at).toBeGreaterThanOrEqual(DELAY_MS - 50);
    expect(await broker.messageCount("todos.flaky.retry")).toBe(0);
    expect(await broker.messageCount("todos.flaky.dlq")).toBe(0);
  });

  it("parks a message that keeps failing after MAX_DELIVERIES", async () => {
    let calls = 0;
    await consumers.register({
      purpose: "broken",
      bindings: [{ exchange: "nexus.commands", routingKey: "todos.broken" }],
      retry: { delayMs: 50 },
      handle: async () => {
        calls += 1;
        throw new Error("always");
      },
    });
    const env = createEnvelope("todos.broken", {}, "nexus-files");

    await broker.publishAs("files", "nexus.commands", "todos.broken", env);
    await until(() => calls === MAX_DELIVERIES);
    await until(
      async () => (await broker.messageCount("todos.broken.dlq")) === 1,
    );

    expect(calls).toBe(MAX_DELIVERIES);
    expect(await broker.messageCount("todos.broken.retry")).toBe(0);
  });

  // Without `retry` the broker counts the attempts. Since RabbitMQ 4.3 only
  // basic.reject counts towards x-delivery-limit: a basic.nack would requeue
  // a message that keeps failing forever.
  it("parks a message that keeps failing without a delayed retry", async () => {
    const previous: number[] = [];
    await consumers.register({
      purpose: "stuck",
      bindings: [{ exchange: "nexus.commands", routingKey: "todos.stuck" }],
      handle: async ({ previousDeliveries }) => {
        previous.push(previousDeliveries);
        throw new Error("always");
      },
    });
    const env = createEnvelope("todos.stuck", {}, "nexus-files");

    await broker.publishAs("files", "nexus.commands", "todos.stuck", env);
    await until(
      async () => (await broker.messageCount("todos.stuck.dlq")) === 1,
    );

    expect(previous).toEqual([0, 1, 2, 3, 4, 5]);
    expect(previous).toHaveLength(MAX_DELIVERIES);
    expect(await broker.messageCount("todos.stuck")).toBe(0);
  });
});
