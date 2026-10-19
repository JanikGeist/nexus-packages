import { createTestBroker, type TestBroker } from "../../testing/src";
import { AmqpConnection, PublishRejectedError } from "../src/amqp-connection";
import { MessagePublisher } from "../src/message-publisher";
import type { ResolvedMessagingOptions } from "../src/messaging-options";
import { OUTBOX_MAX_ATTEMPTS, OutboxService } from "../src/outbox.service";
import { MemoryOutboxStore, defaultConnectForTests } from "./helpers";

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
