/**
 * The images nexus-infra runs in production (docker-compose.yml), so the
 * integration suites test against the same MySQL and RabbitMQ versions.
 * Bump them together with nexus-infra.
 */
export const MYSQL_IMAGE =
  "mysql:8.4.11@sha256:24989179f58856db763f418010c1169fecc944e3ec1ea7e921572d83eb070f70";
export const RABBITMQ_IMAGE =
  "rabbitmq:4.1-management-alpine@sha256:a40e9a1ed1d87d4297e1ce67276af4a25e6e6acaad8206ff01884402e5d4b850";

/** Throwaway credentials of the throwaway containers. */
export const MYSQL_ROOT_PASSWORD = "test";
/**
 * Created by the MySQL image at start; Prisma refuses to run SQL against the
 * `mysql` system database, so `CREATE DATABASE` goes through this one.
 */
export const MYSQL_UTILITY_DATABASE = "nexus_it";
/**
 * What each service's MySQL user may do on its own schema in production
 * (nexus-infra mysql/grants.sh); migrations and tests run with exactly this.
 * Keep it in step with grants.sh.
 */
export const SERVICE_DB_PRIVILEGES =
  "SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES";
export const SERVICE_DB_PASSWORD = "test";
export const BROKER_ADMIN = { user: "admin", password: "test" } as const;
/** Every service's broker user has this password in the test broker. */
export const BROKER_SERVICE_PASSWORD = "test";

/**
 * How the jest global setup hands the containers to the test workers: the
 * workers inherit the environment of the process that ran the setup.
 */
export const ENV = {
  /** `mysql://root:<password>@<host>:<port>`, no database. */
  mysql: "NEXUS_IT_MYSQL_URL",
  /** `<host>:<port>` of the AMQP listener. */
  amqp: "NEXUS_IT_AMQP_ADDRESS",
  /** `http://<host>:<port>` of the management API. */
  management: "NEXUS_IT_RABBITMQ_API",
} as const;

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(
      `${name} is not set: run the integration tests with the global setup of ` +
        `@nexusofconstructs/testing (jest globalSetup "@nexusofconstructs/testing/global-setup")`,
    );
  }
  return value;
}

/** A short random suffix for per-file databases and vhosts. */
export function uniqueName(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
