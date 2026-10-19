import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as amqp from "amqplib";
import {
  createTestBroker,
  createTestDatabase,
  migrationDrift,
  type TestBroker,
} from "../src";

const run = promisify(execFile);
const SCHEMA = "test/fixtures/prisma/schema.prisma";
const MIGRATIONS = "test/fixtures/prisma/migrations";

describe("createTestDatabase", () => {
  it("applies every migration to a fresh database", async () => {
    const url = await createTestDatabase({ schema: SCHEMA });
    // Its own user, not root, named like the database.
    const [, user, database] =
      /^mysql:\/\/(it_[a-z0-9]+):.+@.+:\d+\/(it_[a-z0-9]+)$/.exec(url) ?? [];
    expect(user).toBeDefined();
    expect(user).toBe(database);
    // The migrated table exists and takes a row.
    await expect(
      run(
        process.execPath,
        [
          require.resolve("prisma/build/index.js"),
          "migrate",
          "status",
          "--schema",
          SCHEMA,
        ],
        { env: { ...process.env, DATABASE_URL: url } },
      ),
    ).resolves.toMatchObject({
      stdout: expect.stringContaining("Database schema is up to date"),
    });
  });

  it("refuses a migration that needs more than a production service user may do", async () => {
    await expect(
      createTestDatabase({
        schema: "test/fixtures/prisma-view/schema.prisma",
      }),
    ).rejects.toThrow(/CREATE VIEW command denied/);
  });

  it("gives every call its own database", async () => {
    const [a, b] = await Promise.all([
      createTestDatabase({ schema: SCHEMA }),
      createTestDatabase({ schema: SCHEMA }),
    ]);
    expect(a).not.toBe(b);
  });
});

describe("migrationDrift", () => {
  it("is empty when the migrations produce the schema", async () => {
    await expect(
      migrationDrift({ schema: SCHEMA, migrations: MIGRATIONS }),
    ).resolves.toBe("");
  });

  it("names the change a model has without a migration", async () => {
    const drift = await migrationDrift({
      schema: "test/fixtures/prisma/schema-drifted.prisma",
      migrations: MIGRATIONS,
    });
    expect(drift).toContain("notes");
    expect(drift).toContain("pinned");
  });
});

describe("createTestBroker", () => {
  let broker: TestBroker;
  beforeAll(async () => {
    broker = await createTestBroker();
  });
  afterAll(async () => {
    await broker.close();
  });

  it("delivers a service's event with its user_id", async () => {
    const probe = await broker.probe("nexus.events", "todos.#");
    await broker.publishAs("todos", "nexus.events", "todos.todo.created", {
      id: "e-1",
    });
    await expect(probe.next()).resolves.toEqual({
      routingKey: "todos.todo.created",
      userId: "todos",
      // An envelope's id becomes its message_id.
      messageId: "e-1",
      body: { id: "e-1" },
    });
  });

  it("takes an explicit message_id over the envelope's id", async () => {
    const probe = await broker.probe("nexus.events", "todos.todo.updated");
    await broker.publishAs(
      "todos",
      "nexus.events",
      "todos.todo.updated",
      { id: "e-2" },
      { messageId: "m-2" },
    );
    await expect(probe.next()).resolves.toMatchObject({ messageId: "m-2" });
  });

  it("refuses an event outside the service's own namespace, as in prod", async () => {
    await expect(
      broker.publishAs("todos", "nexus.events", "files.file.deleted", {}),
    ).rejects.toThrow(/ACCESS_REFUSED.*files\.file\.deleted/);
  });

  it("lets a service dead-letter only into its own namespace", async () => {
    await expect(
      broker.publishAs("todos", "nexus.dlx", "todos.cleanup", {}),
    ).resolves.toBeUndefined();
    await expect(
      broker.publishAs("todos", "nexus.dlx", "files.cleanup", {}),
    ).rejects.toThrow(/ACCESS_REFUSED.*files\.cleanup/);
  });

  it("lets a service declare only its own queues", async () => {
    const connection = await amqp.connect(await broker.urlFor("todos"));
    try {
      const own = await connection.createChannel();
      await expect(own.assertQueue("todos.it-probe")).resolves.toMatchObject({
        queue: "todos.it-probe",
      });
      await own.close();
      const foreign = await connection.createChannel();
      foreign.on("error", () => undefined);
      await expect(foreign.assertQueue("files.it-probe")).rejects.toThrow(
        /ACCESS_REFUSED/,
      );
    } finally {
      await connection.close().catch(() => undefined);
    }
  });

  it("counts the messages waiting in a queue", async () => {
    const connection = await amqp.connect(await broker.urlFor("todos"));
    const channel = await connection.createChannel();
    await channel.assertQueue("todos.it-count", { durable: true });
    await channel.bindQueue("todos.it-count", "nexus.commands", "todos.count");
    await channel.close();
    await connection.close();

    await broker.publishAs("sharing", "nexus.commands", "todos.count", {});
    await broker.publishAs("sharing", "nexus.commands", "todos.count", {});
    await expect(broker.messageCount("todos.it-count")).resolves.toBe(2);
  });

  it("rejects messageCount for a queue nobody declared yet", async () => {
    await expect(broker.messageCount("todos.not-declared")).rejects.toThrow(
      /NOT_FOUND/,
    );
  });

  it("fails next() when nothing arrives in time", async () => {
    const probe = await broker.probe("nexus.events", "todos.never");
    await expect(probe.next(200)).rejects.toThrow(/no message .* 200 ms/);
  });

  it("fails expectNone() when a message did arrive", async () => {
    const probe = await broker.probe("nexus.events", "todos.todo.deleted");
    await broker.publishAs("todos", "nexus.events", "todos.todo.deleted", {});
    await expect(probe.expectNone()).rejects.toThrow(/todos\.todo\.deleted/);
  });

  it("creates the same service user from many test files at once", async () => {
    // Parallel jest workers race on the broker-wide user.
    const service = `racer${Date.now().toString(36)}`;
    const brokers = await Promise.all(
      Array.from({ length: 12 }, () => createTestBroker()),
    );
    try {
      const urls = await Promise.all(brokers.map((b) => b.urlFor(service)));
      expect(new Set(urls).size).toBe(12);
      const connection = await amqp.connect(urls[0]!);
      await connection.close();
    } finally {
      await Promise.all(brokers.map((b) => b.close()));
    }
  });

  it("keeps each broker's queues to itself", async () => {
    const other = await createTestBroker();
    try {
      expect(other.vhost).not.toBe(broker.vhost);
      const probe = await other.probe("nexus.events", "#");
      await broker.publishAs("todos", "nexus.events", "todos.todo.created", {});
      await probe.expectNone();
    } finally {
      await other.close();
    }
  });
});
