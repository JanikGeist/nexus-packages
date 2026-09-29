export const AUTHZ_OPTIONS = Symbol("AUTHZ_OPTIONS");

/** HS256 is the only algorithm signed or accepted. */
export const DELEGATION_ALGORITHM = "HS256";
/** Lifetime of a signed delegation token. */
export const DELEGATION_TTL_SECONDS = 60;
/** Clock skew tolerated when verifying `exp`/`nbf`, matching nexus-user. */
export const DELEGATION_CLOCK_TOLERANCE_SECONDS = 30;

const MIN_SECRET_BYTES = 32;
const PLACEHOLDER_SECRET = /^change-?me/i;

export interface AuthzModuleOptions {
  /** This service's name, sent as the `caller` claim, e.g. `nexus-todos`. */
  serviceName: string;
  /** Defaults to `INTERNAL_JWT_SECRET`. */
  secret?: string;
  /** Defaults to `INTERNAL_JWT_ISSUER`. */
  issuer?: string;
  /** Defaults to the comma-separated `ALLOWED_CALLERS`. Empty denies every caller. */
  allowedCallers?: string[];
}

export interface ResolvedAuthzOptions {
  serviceName: string;
  secret: string;
  issuer: string;
  allowedCallers: string[];
}

export class AuthzConfigError extends Error {
  constructor(problems: string[]) {
    super(`Invalid authz configuration: ${problems.join("; ")}`);
    this.name = "AuthzConfigError";
  }
}

/**
 * Fills unset options from the environment and validates the result, so a
 * misconfigured service fails at boot instead of on its first internal call.
 */
export function resolveAuthzOptions(
  options: AuthzModuleOptions,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedAuthzOptions {
  const serviceName = options.serviceName.trim();
  const secret = options.secret ?? env["INTERNAL_JWT_SECRET"] ?? "";
  const issuer = (options.issuer ?? env["INTERNAL_JWT_ISSUER"] ?? "").trim();
  const allowedCallers =
    options.allowedCallers ?? parseList(env["ALLOWED_CALLERS"] ?? "");

  const problems: string[] = [];
  if (serviceName === "") {
    problems.push("serviceName is empty");
  }
  if (secret === "") {
    problems.push("INTERNAL_JWT_SECRET is not set");
  } else if (PLACEHOLDER_SECRET.test(secret)) {
    problems.push("INTERNAL_JWT_SECRET is still a placeholder value");
  } else if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    problems.push(
      `INTERNAL_JWT_SECRET must be at least ${MIN_SECRET_BYTES} bytes`,
    );
  }
  if (issuer === "") {
    problems.push("INTERNAL_JWT_ISSUER is not set");
  }
  if (problems.length > 0) {
    throw new AuthzConfigError(problems);
  }

  return {
    serviceName,
    secret,
    issuer,
    allowedCallers: allowedCallers.map((c) => c.trim()).filter(Boolean),
  };
}

function parseList(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
