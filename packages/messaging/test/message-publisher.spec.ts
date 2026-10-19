import { AmqpConnection, PublishRejectedError } from "../src/amqp-connection";
import { MessagePublisher } from "../src/message-publisher";
import { OPTIONS, fakeBroker } from "./helpers";

function setup() {
  const broker = fakeBroker();
  const amqp = new AmqpConnection(OPTIONS, broker.connect);
  const publisher = new MessagePublisher(OPTIONS, amqp);
  return { broker, publisher, publish: broker.channel("publish").publish };
}

describe("MessagePublisher", () => {
  it("publishes an event to nexus.events with the broker user as user_id", async () => {
    const { publisher, publish } = setup();

    const envelope = await publisher.publishEvent(
      "todos.todo.completed",
      { todoId: "t1" },
      { correlationId: "corr-1" },
    );

    expect(publish).toHaveBeenCalledTimes(1);
    const [exchange, routingKey, body, props] = publish.mock.calls[0];
    expect(exchange).toBe("nexus.events");
    expect(routingKey).toBe("todos.todo.completed");
    expect(JSON.parse((body as Buffer).toString())).toEqual(envelope);
    expect(props).toMatchObject({
      messageId: envelope.id,
      userId: "todos",
      appId: "nexus-todos",
      type: "todos.todo.completed",
      contentType: "application/json",
      persistent: true,
      mandatory: false,
      correlationId: "corr-1",
    });
    expect(props.timestamp).toBe(
      Math.floor(Date.parse(envelope.occurredAt) / 1000),
    );
  });

  it.each(["files.file.deleted", "todos.deleted", "todos.todo.done.now"])(
    "refuses event type %s outside todos.<aggregate>.<event>",
    async (type) => {
      const { publisher, publish } = setup();
      await expect(publisher.publishEvent(type, {})).rejects.toThrow(
        "must be todos.<aggregate>.<event>",
      );
      expect(publish).not.toHaveBeenCalled();
    },
  );

  it("sends a command to nexus.commands under its routing key", async () => {
    const { publisher, publish } = setup();

    await publisher.sendCommand("notifications.send", { a: 1 });

    expect(publish.mock.calls[0].slice(0, 2)).toEqual([
      "nexus.commands",
      "notifications.send",
    ]);
    expect(publish.mock.calls[0][3]).toMatchObject({ mandatory: true });
  });

  it("rejects a command the broker returns as unroutable", async () => {
    const { broker, publisher, publish } = setup();
    publish.mockImplementationOnce(
      async (
        _e: string,
        key: string,
        _b: Buffer,
        props: { messageId: string },
      ) => {
        // RabbitMQ returns the message before it confirms it.
        broker.raw.emit("return", {
          fields: { routingKey: key },
          properties: { messageId: props.messageId },
        });
        return true;
      },
    );

    const sent = publisher.sendCommand("nobody.listens", {});

    await expect(sent).rejects.toBeInstanceOf(PublishRejectedError);
    await expect(sent).rejects.toMatchObject({ reason: "unroutable" });
    // The next command is not affected by the earlier return.
    await expect(
      publisher.sendCommand("notifications.send", {}),
    ).resolves.toBeDefined();
  });

  it("rejects a message the broker nacks", async () => {
    const { publisher, publish } = setup();
    publish.mockRejectedValueOnce(new Error("message nacked"));

    await expect(
      publisher.sendCommand("notifications.send", {}),
    ).rejects.toMatchObject({ name: "PublishRejectedError", reason: "nacked" });
  });

  it("fails when the broker does not confirm", async () => {
    const { publisher, publish } = setup();
    publish.mockRejectedValueOnce(new Error("timeout"));

    await expect(
      publisher.sendCommand("notifications.send", {}),
    ).rejects.toThrow("timeout");
    publish.mockRejectedValueOnce(new Error("timeout"));
    await expect(
      publisher.sendCommand("notifications.send", {}),
    ).rejects.not.toBeInstanceOf(PublishRejectedError);
  });
});

describe("AmqpConnection", () => {
  it("connects once with the service as connection name and applies prefetch", () => {
    const broker = fakeBroker();
    new AmqpConnection(OPTIONS, broker.connect);

    expect(broker.connect).toHaveBeenCalledWith([OPTIONS.url], {
      heartbeatIntervalInSeconds: 20,
      connectionOptions: {
        clientProperties: { connection_name: "nexus-todos" },
      },
    });
    expect(broker.raw.prefetch).toHaveBeenCalledWith(10);
  });

  it("closes channels and the connection on shutdown", async () => {
    const broker = fakeBroker();
    const amqp = new AmqpConnection(OPTIONS, broker.connect);

    await amqp.onApplicationShutdown();

    expect(broker.channel("publish").close).toHaveBeenCalled();
    expect(broker.channel("consume").close).toHaveBeenCalled();
    expect(broker.connection.close).toHaveBeenCalled();
  });
});
