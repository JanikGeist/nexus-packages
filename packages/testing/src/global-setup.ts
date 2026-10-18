import { GenericContainer, Wait } from "testcontainers";
import type { StartedTestContainer } from "testcontainers";
import {
  BROKER_ADMIN,
  ENV,
  MYSQL_IMAGE,
  MYSQL_ROOT_PASSWORD,
  MYSQL_UTILITY_DATABASE,
  RABBITMQ_IMAGE,
} from "./infra";

/** Read by the global teardown, which runs in the same process. */
export const CONTAINERS = Symbol.for("nexus-testing.containers");

type GlobalWithContainers = typeof globalThis & {
  [CONTAINERS]?: StartedTestContainer[];
};

/**
 * Jest `globalSetup`: starts one MySQL and one RabbitMQ container for the
 * whole run. Each test file then takes its own database
 * (`createTestDatabase`) and its own vhost (`createTestBroker`), so files
 * running in parallel never see each other's rows or queues.
 */
export default async function globalSetup(): Promise<void> {
  const [mysql, rabbitmq] = await Promise.all([
    new GenericContainer(MYSQL_IMAGE)
      .withEnvironment({
        MYSQL_ROOT_PASSWORD,
        MYSQL_DATABASE: MYSQL_UTILITY_DATABASE,
      })
      // The data only lives for this run; tmpfs makes migrations fast.
      .withTmpFs({ "/var/lib/mysql": "rw" })
      .withExposedPorts(3306)
      // The entrypoint first starts a temporary server without networking
      // (port: 0); the real one listens on 3306.
      .withWaitStrategy(Wait.forLogMessage(/ready for connections.*port: 3306/))
      .withStartupTimeout(120_000)
      .start(),
    new GenericContainer(RABBITMQ_IMAGE)
      .withCopyContentToContainer([
        {
          content:
            `default_user = ${BROKER_ADMIN.user}\n` +
            `default_pass = ${BROKER_ADMIN.password}\n`,
          target: "/etc/rabbitmq/conf.d/90-integration.conf",
        },
      ])
      .withExposedPorts(5672, 15672)
      .withWaitStrategy(Wait.forLogMessage(/Server startup complete/))
      .withStartupTimeout(120_000)
      .start(),
  ]);

  (globalThis as GlobalWithContainers)[CONTAINERS] = [mysql, rabbitmq];

  process.env[ENV.mysql] =
    `mysql://root:${MYSQL_ROOT_PASSWORD}@${mysql.getHost()}:${mysql.getMappedPort(3306)}`;
  process.env[ENV.amqp] =
    `${rabbitmq.getHost()}:${rabbitmq.getMappedPort(5672)}`;
  process.env[ENV.management] =
    `http://${rabbitmq.getHost()}:${rabbitmq.getMappedPort(15672)}`;
}
