# @nexusofconstructs/testing

Integration tests for the NexusOfConstructs NestJS services against **real** MySQL and RabbitMQ, the
same images nexus-infra runs in production, started with [Testcontainers](https://node.testcontainers.org/).
Needs a Docker daemon (CI runners and the local dev machine; not cloud sessions).

- One MySQL and one RabbitMQ container per jest run (global setup), stopped at the end.
- `createTestDatabase()`: a fresh database per test file with its own user holding exactly the production
  privileges of a service user (nexus-infra `mysql/grants.sh`), migrated as that user with `prisma migrate deploy`.
- `openApiOperations(document)`: every `"<METHOD> <path>"` of an OpenAPI document, for test matrices that must cover every route.
- `migrationDrift()`: what `schema.prisma` has that the migrations don't (`""` when they match).
- `createTestBroker()`: an isolated vhost per test file with nexus-infra's exchanges (`nexus.events`,
  `nexus.commands`, `nexus.dlx`) and broker users with the same permissions as in production, so a
  publish outside the service's namespace is refused here too.

## Setup

`jest.integration.config.ts` next to the service's `jest.config.ts`:

```ts
import type { Config } from "jest";
import base from "./jest.config";

const config: Config = {
  ...base,
  testRegex: "test/.*\\.int-spec\\.ts$",
  globalSetup: "@nexusofconstructs/testing/global-setup",
  globalTeardown: "@nexusofconstructs/testing/global-teardown",
  testTimeout: 60_000,
};

export default config;
```

`package.json`: `"test:integration": "jest -c jest.integration.config.ts"`. `npm test` keeps matching only
`*.spec.ts`, so it stays Docker-free. In CI, `node-service.yml` runs the suites in their own job with
`integration: true`.

## A test file

```ts
import {
  createTestBroker,
  createTestDatabase,
  type TestBroker,
} from "@nexusofconstructs/testing";

let broker: TestBroker;

beforeAll(async () => {
  process.env["DATABASE_URL"] = await createTestDatabase();
  broker = await createTestBroker();
  process.env["AMQP_URL"] = await broker.urlFor("todos");
  // …then compile the AppModule and call configureApp() as in the e2e tests.
});

afterAll(() => broker.close());

it("publishes todos.todo.created", async () => {
  const probe = await broker.probe("nexus.events", "todos.todo.created");
  // …create a todo through the API…
  await expect(probe.next()).resolves.toMatchObject({ userId: "todos" });
});
```

`broker.publishAs(service, exchange, routingKey, body)` sends a message the way another service would
(stamped with its `user_id`), and `broker.messageCount(queue)` reads a queue such as a `.dlq`.
