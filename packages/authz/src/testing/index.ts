import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWTPayload,
} from "jose";
import { ACCESS_TOKEN_HEADER } from "../forwarded-identity.guard";
import type { Identity } from "../identity";
import type { OidcConfig } from "../oidc";

export interface TestOidc {
  /** Replaces the real one: `.overrideProvider(OIDC_CONFIG).useValue(oidc.config)`. */
  config: OidcConfig;
  /** A signed access token for this identity, as Keycloak would issue it. */
  token(identity: TestIdentity, claims?: JWTPayload): Promise<string>;
  /** The headers Traefik sets after oauth2-proxy: the token plus X-Auth-Request-*. */
  headers(identity: TestIdentity): Promise<Record<string, string>>;
}

export type TestIdentity = Pick<Identity, "userId"> & Partial<Identity>;

/**
 * A local issuer for tests: its own RSA key pair and JWKS, so the guard verifies
 * real signatures instead of being switched off. Create it once per suite.
 */
export async function createTestOidc(
  issuer = "http://auth.test/realms/nexus",
  audience = "nexus-api",
): Promise<TestOidc> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" };
  const config: OidcConfig = {
    issuer,
    audience,
    keySet: createLocalJWKSet({ keys: [jwk] }),
  };

  const token = (identity: TestIdentity, claims: JWTPayload = {}) => {
    const now = Math.floor(Date.now() / 1000);
    // Claims last, so a test can override any of them (aud, iss, exp, typ, ...).
    return new SignJWT({
      typ: "Bearer",
      sub: identity.userId,
      iss: issuer,
      aud: audience,
      iat: now,
      exp: now + 300,
      email: identity.email ?? `${identity.userId}@example.test`,
      preferred_username: identity.username ?? identity.userId,
      realm_access: { roles: identity.roles ?? ["ROLE_USER"] },
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .sign(privateKey);
  };

  return {
    config,
    token,
    async headers(identity) {
      return {
        [ACCESS_TOKEN_HEADER]: await token(identity),
        "x-auth-request-user": identity.userId,
        "x-auth-request-email":
          identity.email ?? `${identity.userId}@example.test`,
        "x-auth-request-preferred-username":
          identity.username ?? identity.userId,
      };
    },
  };
}
