export const MESSAGING_OPTIONS = Symbol("MESSAGING_OPTIONS");

/** Exchanges declared by nexus-infra. Services never declare exchanges. */
export const EVENTS_EXCHANGE = "nexus.events";
export const COMMANDS_EXCHANGE = "nexus.commands";
export const DEAD_LETTER_EXCHANGE = "nexus.dlx";

/**
 * The quorum queues' `x-delivery-limit`. RabbitMQ 4 counts it as failed
 * *re*deliveries: a message that keeps failing is delivered `MAX_DELIVERIES`
 * times (the first delivery plus 5 retries) before it is dead-lettered.
 */
export const DELIVERY_LIMIT = 5;
export const MAX_DELIVERIES = DELIVERY_LIMIT + 1;

const SERVICE_NAME = /^[a-z][a-z0-9-]*$/;
const DEFAULT_PREFETCH = 10;
const DEFAULT_CONCURRENCY = 2;

export interface MessagingModuleOptions {
  /**
   * The short service name, e.g. `todos`. It is the broker user, the AMQP
   * `user_id` stamped on every message, the queue prefix (`todos.<purpose>`)
   * and the event prefix (`todos.<aggregate>.<event>`).
   */
  serviceName: string;
  /** Envelope `source`. Defaults to `nexus-<serviceName>`. */
  source?: string;
  /** Defaults to `AMQP_URL`, e.g. `amqp://todos:<password>@rabbitmq:5672/nexus`. */
  url?: string;
  /** Unacknowledged deliveries per consumer channel. Defaults to 10. */
  prefetch?: number;
  /**
   * Messages handled at once across all consumers. Each one holds a database
   * transaction, and so a pooled connection, while it runs. Defaults to 2.
   */
  concurrency?: number;
}

export interface ResolvedMessagingOptions {
  serviceName: string;
  source: string;
  url: string;
  prefetch: number;
  concurrency: number;
}

export class MessagingConfigError extends Error {
  constructor(problems: string[]) {
    super(`Invalid messaging configuration: ${problems.join("; ")}`);
    this.name = "MessagingConfigError";
  }
}

/**
 * Fills unset options from the environment and validates the result, so a
 * misconfigured service fails at boot instead of on its first publish.
 */
export function resolveMessagingOptions(
  options: MessagingModuleOptions,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedMessagingOptions {
  const serviceName = options.serviceName.trim();
  const url = (options.url ?? env["AMQP_URL"] ?? "").trim();
  const prefetch = options.prefetch ?? DEFAULT_PREFETCH;
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;

  const problems: string[] = [];
  if (!SERVICE_NAME.test(serviceName)) {
    problems.push(`serviceName "${serviceName}" must match ${SERVICE_NAME}`);
  }
  if (url === "") {
    problems.push("AMQP_URL is not set");
  } else {
    const user = brokerUser(url);
    if (user === null) {
      problems.push("AMQP_URL must be an amqp:// or amqps:// URL");
    } else if (user !== serviceName) {
      // The broker rejects a user_id that doesn't match the connection's
      // user, so every publish would fail.
      problems.push(
        `AMQP_URL connects as "${user}", but serviceName is "${serviceName}"`,
      );
    }
  }
  if (!Number.isInteger(prefetch) || prefetch < 1) {
    problems.push("prefetch must be a positive integer");
  }
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    problems.push("concurrency must be a positive integer");
  }
  if (problems.length > 0) {
    throw new MessagingConfigError(problems);
  }

  return {
    serviceName,
    source: options.source ?? `nexus-${serviceName}`,
    url,
    prefetch,
    concurrency,
  };
}

function brokerUser(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "amqp:" && parsed.protocol !== "amqps:") {
      return null;
    }
    return decodeURIComponent(parsed.username);
  } catch {
    return null;
  }
}
