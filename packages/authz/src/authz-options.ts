export const AUTHZ_OPTIONS = Symbol("AUTHZ_OPTIONS");

const PLACEHOLDER_SECRET = /^change-?me/i;

export interface AuthzModuleOptions {
  /**
   * This service's name, e.g. `nexus-todos`. It is its Keycloak client ID: the
   * `azp` of the tokens it requests and the `aud` it accepts on internal routes.
   */
  serviceName: string;
  /**
   * Whether this service calls other services (`ServiceTokenClient`). Then its
   * client secret is required at boot rather than on the first call.
   */
  callsServices?: boolean;
  /** Defaults to `OIDC_CLIENT_SECRET`. */
  clientSecret?: string;
  /**
   * The realm's token endpoint, reachable from the container. Defaults to
   * `OIDC_TOKEN_URL`, else `OIDC_JWKS_URL` with `/certs` replaced by `/token`.
   */
  tokenUrl?: string;
  /** Defaults to the comma-separated `ALLOWED_CALLERS`. Empty denies every caller. */
  allowedCallers?: string[];
}

export interface ResolvedAuthzOptions {
  serviceName: string;
  /** Empty when the service doesn't call others. */
  clientSecret: string;
  /** Empty when the service doesn't call others. */
  tokenUrl: string;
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
  const allowedCallers =
    options.allowedCallers ?? parseList(env["ALLOWED_CALLERS"] ?? "");

  const problems: string[] = [];
  if (serviceName === "") {
    problems.push("serviceName is empty");
  }

  let clientSecret = "";
  let tokenUrl = "";
  if (options.callsServices) {
    clientSecret = (
      options.clientSecret ??
      env["OIDC_CLIENT_SECRET"] ??
      ""
    ).trim();
    tokenUrl = (
      options.tokenUrl ??
      env["OIDC_TOKEN_URL"] ??
      tokenUrlFromJwksUrl(env["OIDC_JWKS_URL"] ?? "")
    ).trim();
    if (clientSecret === "") {
      problems.push("OIDC_CLIENT_SECRET is not set");
    } else if (PLACEHOLDER_SECRET.test(clientSecret)) {
      problems.push("OIDC_CLIENT_SECRET is still a placeholder value");
    }
    if (tokenUrl === "") {
      problems.push("OIDC_TOKEN_URL is not set (nor OIDC_JWKS_URL)");
    } else if (!URL.canParse(tokenUrl)) {
      problems.push("OIDC_TOKEN_URL is not a URL");
    }
  }
  if (problems.length > 0) {
    throw new AuthzConfigError(problems);
  }

  return {
    serviceName,
    clientSecret,
    tokenUrl,
    allowedCallers: allowedCallers.map((c) => c.trim()).filter(Boolean),
  };
}

/** Keycloak serves both under `.../protocol/openid-connect/`. */
function tokenUrlFromJwksUrl(jwksUrl: string): string {
  const trimmed = jwksUrl.trim();
  return trimmed.endsWith("/certs")
    ? `${trimmed.slice(0, -"/certs".length)}/token`
    : "";
}

function parseList(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
