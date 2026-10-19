import { randomUUID } from "node:crypto";
import * as amqp from "amqplib";
import {
  BROKER_ADMIN,
  BROKER_SERVICE_PASSWORD,
  ENV,
  requireEnv,
  uniqueName,
} from "./infra";

/** The exchanges nexus-infra declares (rabbitmq/definitions.json). */
const EXCHANGES = [
  { name: "nexus.events", type: "topic" },
  { name: "nexus.commands", type: "direct" },
  { name: "nexus.dlx", type: "topic" },
] as const;

export interface ReceivedMessage {
  routingKey: string;
  /** AMQP `user_id`: the broker user that published it. */
  userId: string | undefined;
  messageId: string | undefined;
  body: unknown;
}

export interface Probe {
  /** The next message, or a rejection after `timeoutMs` (default 5 s). */
  next(timeoutMs?: number): Promise<ReceivedMessage>;
  /** Waits `ms` (default 300) and fails if any message arrived meanwhile. */
  expectNone(ms?: number): Promise<void>;
  close(): Promise<void>;
}

export interface TestBroker {
  vhost: string;
  /**
   * `amqp://<service>:…@…/<vhost>` for that service's broker user, with the
   * permissions nexus-infra's `rabbitmq/entrypoint.sh` gives it. Set it as
   * `AMQP_URL` before the testing module is compiled.
   */
  urlFor(service: string): Promise<string>;
  /**
   * A temporary queue bound to `exchange` with `routingKey` (topic patterns
   * allowed). Bind it before the action that should publish.
   */
  probe(exchange: string, routingKey: string): Promise<Probe>;
  /**
   * Publishes `body` as JSON the way another service would, stamped with its
   * `user_id`, e.g. a `files.file.deleted` event for a consumer under test.
   * `message_id` is the envelope's `id` when `body` has one.
   */
  publishAs(
    service: string,
    exchange: string,
    routingKey: string,
    body: unknown,
    options?: { messageId?: string },
  ): Promise<void>;
  /**
   * Messages ready in a queue, e.g. a `<service>.<purpose>.dlq`. Rejects while
   * the queue doesn't exist yet (poll it until a consumer has declared it).
   */
  messageCount(queue: string): Promise<number>;
  /** Closes the probes and deletes the vhost with everything in it. */
  close(): Promise<void>;
}

async function api(
  method: "GET" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<unknown> {
  const auth = Buffer.from(
    `${BROKER_ADMIN.user}:${BROKER_ADMIN.password}`,
  ).toString("base64");
  const response = await fetch(`${requireEnv(ENV.management)}/api${path}`, {
    method,
    headers: {
      authorization: `Basic ${auth}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(
      `RabbitMQ API ${method} ${path}: ${response.status} ${await response.text()}`,
    );
  }
  const text = await response.text();
  return text === "" ? undefined : JSON.parse(text);
}

function amqpUrl(user: string, password: string, vhost: string): string {
  return `amqp://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${requireEnv(ENV.amqp)}/${encodeURIComponent(vhost)}`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Creates an isolated vhost with nexus-infra's exchanges. Every test file
 * gets its own, so parallel files never consume each other's queues.
 */
export async function createTestBroker(): Promise<TestBroker> {
  const vhost = uniqueName("it");
  const v = encodeURIComponent(vhost);
  await api("PUT", `/vhosts/${v}`, {});
  await api("PUT", `/permissions/${v}/${BROKER_ADMIN.user}`, {
    configure: ".*",
    write: ".*",
    read: ".*",
  });
  for (const exchange of EXCHANGES) {
    await api("PUT", `/exchanges/${v}/${encodeURIComponent(exchange.name)}`, {
      type: exchange.type,
      durable: true,
      auto_delete: false,
    });
  }

  const admin = await amqp.connect(
    amqpUrl(BROKER_ADMIN.user, BROKER_ADMIN.password, vhost),
  );
  const probes = new Set<Probe>();
  const users = new Set<string>();

  async function ensureUser(service: string): Promise<void> {
    if (users.has(service)) return;
    const user = encodeURIComponent(service);
    // Users are broker-wide and every file sets the same password. Two files
    // creating the same user at once make RabbitMQ answer the slower one with
    // 400 user_already_exists: the user is there, as wanted.
    await api("PUT", `/users/${user}`, {
      password: BROKER_SERVICE_PASSWORD,
      tags: "",
    }).catch((error: Error) => {
      if (!error.message.includes("user_already_exists")) throw error;
    });
    // Mirrors nexus-infra rabbitmq/entrypoint.sh: own queues only, the
    // shared exchanges, events and dead letters in its own namespace.
    const own = `${escapeRegex(service)}\\..*`;
    const shared = `^(nexus\\.events|nexus\\.commands|nexus\\.dlx|${own})$`;
    await api("PUT", `/permissions/${v}/${user}`, {
      configure: `^${own}`,
      write: shared,
      read: shared,
    });
    for (const exchange of ["nexus.events", "nexus.dlx"]) {
      await api("PUT", `/topic-permissions/${v}/${user}`, {
        exchange,
        write: `^${escapeRegex(service)}\\.`,
        read: ".*",
      });
    }
    users.add(service);
  }

  return {
    vhost,

    async urlFor(service) {
      await ensureUser(service);
      return amqpUrl(service, BROKER_SERVICE_PASSWORD, vhost);
    },

    async probe(exchange, routingKey) {
      const channel = await admin.createChannel();
      const { queue } = await channel.assertQueue("", {
        exclusive: true,
        autoDelete: true,
      });
      await channel.bindQueue(queue, exchange, routingKey);
      const buffered: ReceivedMessage[] = [];
      const waiting: Array<(message: ReceivedMessage) => void> = [];
      await channel.consume(
        queue,
        (raw) => {
          if (raw === null) return;
          const text = raw.content.toString("utf8");
          let body: unknown = text;
          try {
            body = JSON.parse(text);
          } catch {
            // Not JSON: hand over the raw text.
          }
          const message: ReceivedMessage = {
            routingKey: raw.fields.routingKey,
            userId: raw.properties.userId as string | undefined,
            messageId: raw.properties.messageId as string | undefined,
            body,
          };
          const resolve = waiting.shift();
          if (resolve) resolve(message);
          else buffered.push(message);
        },
        { noAck: true },
      );

      const probe: Probe = {
        next(timeoutMs = 5_000) {
          const ready = buffered.shift();
          if (ready) return Promise.resolve(ready);
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              const index = waiting.indexOf(done);
              if (index >= 0) waiting.splice(index, 1);
              reject(
                new Error(
                  `no message on ${exchange} "${routingKey}" within ${timeoutMs} ms`,
                ),
              );
            }, timeoutMs);
            const done = (message: ReceivedMessage) => {
              clearTimeout(timer);
              resolve(message);
            };
            waiting.push(done);
          });
        },
        async expectNone(ms = 300) {
          await new Promise((resolve) => setTimeout(resolve, ms));
          if (buffered.length > 0) {
            throw new Error(
              `unexpected message on ${exchange}: ${buffered[0]!.routingKey}`,
            );
          }
        },
        async close() {
          probes.delete(probe);
          await channel.close().catch(() => undefined);
        },
      };
      probes.add(probe);
      return probe;
    },

    async publishAs(service, exchange, routingKey, body, options = {}) {
      await ensureUser(service);
      const connection = await amqp.connect(
        amqpUrl(service, BROKER_SERVICE_PASSWORD, vhost),
      );
      try {
        const channel = await connection.createConfirmChannel();
        // An envelope's id is its message_id (nexus-messaging deduplicates on it).
        const envelopeId = (body as { id?: unknown } | null)?.id;
        const messageId =
          options.messageId ??
          (typeof envelopeId === "string" ? envelopeId : randomUUID());
        await new Promise<void>((resolve, reject) => {
          // A refused publish (e.g. a routing key outside the service's
          // topic permissions) closes the channel without confirming.
          channel.once("error", reject);
          channel.once("close", () =>
            reject(
              new Error("channel closed before the publish was confirmed"),
            ),
          );
          channel.publish(
            exchange,
            routingKey,
            Buffer.from(JSON.stringify(body)),
            {
              persistent: true,
              contentType: "application/json",
              messageId,
              userId: service,
            },
            (error) => (error ? reject(error) : resolve()),
          );
        });
        await channel.close().catch(() => undefined);
      } finally {
        await connection.close().catch(() => undefined);
      }
    },

    async messageCount(queue) {
      // Over AMQP, not the management API: its statistics lag by seconds.
      const channel = await admin.createChannel();
      // A missing queue closes the channel with an error; checkQueue rejects
      // with it, so the event itself is not needed.
      channel.on("error", () => undefined);
      try {
        return (await channel.checkQueue(queue)).messageCount;
      } finally {
        await channel.close().catch(() => undefined);
      }
    },

    async close() {
      await Promise.all([...probes].map((probe) => probe.close()));
      await admin.close().catch(() => undefined);
      await api("DELETE", `/vhosts/${v}`);
    },
  };
}
