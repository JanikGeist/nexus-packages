import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import {
  createRemoteJWKSet,
  errors as joseErrors,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";
import { AuthzConfigError } from "./authz-options";
import type { Identity } from "./identity";

export const OIDC_CONFIG = Symbol("OIDC_CONFIG");

/** Keycloak signs access tokens with RS256; nothing else is accepted. */
export const ACCESS_TOKEN_ALGORITHMS = ["RS256"];
/** Clock skew tolerated on `exp`/`nbf`, as for delegation tokens. */
export const ACCESS_TOKEN_CLOCK_TOLERANCE_SECONDS = 30;

export interface OidcConfig {
  /** The `iss` every access token must carry, e.g. `https://auth.<domain>/realms/nexus`. */
  issuer: string;
  /** The `aud` every access token must carry: `nexus-api`. */
  audience: string;
  /** Resolves the realm's signing keys (the JWKS), cached and refreshed by jose. */
  keySet: JWTVerifyGetKey;
}

/**
 * Reads OIDC_ISSUER, OIDC_JWKS_URL (the in-network certs endpoint, e.g.
 * http://keycloak:8080/realms/nexus/protocol/openid-connect/certs) and
 * OIDC_AUDIENCE (default nexus-api), so a misconfigured service fails at boot.
 */
export function resolveOidcConfig(
  env: NodeJS.ProcessEnv = process.env,
): OidcConfig {
  const issuer = (env["OIDC_ISSUER"] ?? "").trim();
  const jwksUrl = (env["OIDC_JWKS_URL"] ?? "").trim();
  const audience = (env["OIDC_AUDIENCE"] ?? "nexus-api").trim();

  const problems: string[] = [];
  if (issuer === "") problems.push("OIDC_ISSUER is not set");
  if (jwksUrl === "") problems.push("OIDC_JWKS_URL is not set");
  else if (!URL.canParse(jwksUrl)) problems.push("OIDC_JWKS_URL is not a URL");
  if (audience === "") problems.push("OIDC_AUDIENCE is empty");
  if (problems.length > 0) throw new AuthzConfigError(problems);

  return {
    issuer,
    audience,
    keySet: createRemoteJWKSet(new URL(jwksUrl), {
      timeoutDuration: 5000,
      cooldownDuration: 30_000,
    }),
  };
}

/**
 * Verifies the Keycloak access token oauth2-proxy passes along
 * (X-Auth-Request-Access-Token) and turns its claims into the caller's identity.
 */
@Injectable()
export class AccessTokenVerifier {
  constructor(@Inject(OIDC_CONFIG) private readonly config: OidcConfig) {}

  async verify(token: string): Promise<Identity> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.config.keySet, {
        issuer: this.config.issuer,
        audience: this.config.audience,
        algorithms: ACCESS_TOKEN_ALGORITHMS,
        clockTolerance: ACCESS_TOKEN_CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ["exp", "sub"],
      }));
    } catch (err) {
      throw new UnauthorizedException(describe(err));
    }

    // Keycloak marks access tokens typ=Bearer; ID and refresh tokens differ.
    if (payload["typ"] !== "Bearer") {
      throw new UnauthorizedException("Not an access token");
    }

    return {
      userId: payload.sub as string,
      email: stringClaim(payload, "email"),
      username: stringClaim(payload, "preferred_username"),
      roles: realmRoles(payload),
    };
  }
}

function stringClaim(payload: JWTPayload, name: string): string {
  const value = payload[name];
  return typeof value === "string" ? value : "";
}

/** Realm roles from `realm_access.roles`, only the platform's ROLE_* ones. */
function realmRoles(payload: JWTPayload): string[] {
  const access = payload["realm_access"];
  if (typeof access !== "object" || access === null) return [];
  const roles = (access as { roles?: unknown }).roles;
  if (!Array.isArray(roles)) return [];
  return roles.filter(
    (r): r is string => typeof r === "string" && r.startsWith("ROLE_"),
  );
}

function describe(err: unknown): string {
  if (err instanceof joseErrors.JWTExpired) return "Access token expired";
  if (err instanceof joseErrors.JWTClaimValidationFailed) {
    return `Access token ${err.claim} is invalid`;
  }
  // Signature, format and key lookup failures all read the same to the caller.
  return "Invalid access token";
}
