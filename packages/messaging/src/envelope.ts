import { randomUUID } from "node:crypto";

/** The JSON body of every message on the bus. */
export interface MessageEnvelope<T = unknown> {
  /** UUID; also the AMQP `message_id`. Consumers deduplicate on it. */
  id: string;
  /** `<service>.<aggregate>.<event>` for events, the routing key for commands. */
  type: string;
  /** Schema version of `data`. */
  version: number;
  /** ISO-8601 timestamp of when the fact happened or the command was issued. */
  occurredAt: string;
  /** Publishing service, e.g. `nexus-todos`. Informational: trust `caller`. */
  source: string;
  correlationId?: string;
  data: T;
}

export interface EnvelopeOptions {
  version?: number;
  correlationId?: string;
  occurredAt?: Date;
}

export function createEnvelope<T>(
  type: string,
  data: T,
  source: string,
  options: EnvelopeOptions = {},
): MessageEnvelope<T> {
  return {
    id: randomUUID(),
    type,
    version: options.version ?? 1,
    occurredAt: (options.occurredAt ?? new Date()).toISOString(),
    source,
    ...(options.correlationId !== undefined
      ? { correlationId: options.correlationId }
      : {}),
    data,
  };
}

/** Thrown for a message that can never be processed. It skips the retries. */
export class PoisonMessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PoisonMessageError";
  }
}

/** Parses and shape-checks a message body. Throws `PoisonMessageError`. */
export function parseEnvelope(body: Buffer): MessageEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(body.toString("utf8"));
  } catch {
    throw new PoisonMessageError("body is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PoisonMessageError("body is not a JSON object");
  }
  const v = value as Record<string, unknown>;
  const missing = ["id", "type", "occurredAt", "source"].filter(
    (key) => typeof v[key] !== "string" || v[key] === "",
  );
  if (typeof v["version"] !== "number") missing.push("version");
  if (!("data" in v)) missing.push("data");
  if (missing.length > 0) {
    throw new PoisonMessageError(
      `envelope is missing or has invalid: ${missing.join(", ")}`,
    );
  }
  return v as unknown as MessageEnvelope;
}
