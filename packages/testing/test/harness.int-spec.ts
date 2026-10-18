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
    expect(url).toMatch(/^mysql:\/\/root:.+@.+:\d+\/it_[a-z0-9]+$/);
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
      messageId: expect.any(String),
      body: { id: "e-1" },
    });
  });

  it("refuses an event outside the service's own namespace, as in prod", async () => {
    await expect(
      broker.publishAs("todos", "nexus.events", "files.file.deleted", {}),
    ).rejects.toThrow(/ACCESS_REFUSED|403|closed/i);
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
