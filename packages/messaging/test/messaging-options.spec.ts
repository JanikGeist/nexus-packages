import {
  MessagingConfigError,
  resolveMessagingOptions,
} from "../src/messaging-options";

const URL = "amqp://todos:secret@rabbitmq:5672/nexus";

describe("resolveMessagingOptions", () => {
  it("fills the url from AMQP_URL and derives the source", () => {
    expect(
      resolveMessagingOptions({ serviceName: "todos" }, { AMQP_URL: URL }),
    ).toEqual({
      serviceName: "todos",
      source: "nexus-todos",
      url: URL,
      prefetch: 10,
      concurrency: 2,
    });
  });

  it("prefers explicit options over the environment", () => {
    const resolved = resolveMessagingOptions(
      {
        serviceName: "todos",
        url: URL,
        source: "todo-svc",
        prefetch: 1,
        concurrency: 4,
      },
      { AMQP_URL: "amqp://other:x@h/nexus" },
    );
    expect(resolved).toMatchObject({
      url: URL,
      source: "todo-svc",
      prefetch: 1,
      concurrency: 4,
    });
  });

  it("rejects a url whose user is not the service", () => {
    expect(() =>
      resolveMessagingOptions(
        { serviceName: "todos" },
        { AMQP_URL: "amqp://files:secret@rabbitmq/nexus" },
      ),
    ).toThrow('AMQP_URL connects as "files", but serviceName is "todos"');
  });

  it("lists every problem at once", () => {
    let error: unknown;
    try {
      resolveMessagingOptions(
        { serviceName: "Todos!", prefetch: 0, concurrency: 0 },
        {},
      );
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(MessagingConfigError);
    const text = (error as Error).message;
    expect(text).toContain("serviceName");
    expect(text).toContain("AMQP_URL is not set");
    expect(text).toContain("prefetch");
    expect(text).toContain("concurrency");
  });

  it("rejects a url that is not amqp", () => {
    expect(() =>
      resolveMessagingOptions(
        { serviceName: "todos" },
        { AMQP_URL: "http://todos:x@rabbitmq/nexus" },
      ),
    ).toThrow("amqp:// or amqps://");
  });
});
