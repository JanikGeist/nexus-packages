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
import type { ServiceTokenClient } from "../service-token.client";

export interface TestOidc {
  /** Replaces the real one: `.overrideProvider(OIDC_CONFIG).useValue(oidc.config)`. */
  config: OidcConfig;
  /** A signed access token for this identity, as Keycloak would issue it. */
  token(identity: TestIdentity, claims?: JWTPayload): Promise<string>;
  /** The headers Traefik sets after oauth2-proxy: the token plus X-Auth-Request-*. */
  headers(identity: TestIdentity): Promise<Record<string, string>>;
  /**
   * A service-to-service token as Keycloak issues it: `caller`'s own (client
   * credentials, `client_id` = `azp`) or, with `userId`, one it got by
   * exchanging that user's token (`sub` = the user, no `client_id`).
   */
  serviceToken(
    caller: string,
    audience: string,
    options?: { userId?: string; claims?: JWTPayload },
  ): Promise<string>;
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

  const sign = (payload: JWTPayload) =>
    new SignJWT(payload)
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .sign(privateKey);

  return {
    config,
    token,
    serviceToken(caller, aud, { userId, claims = {} } = {}) {
      const now = Math.floor(Date.now() / 1000);
      return sign({
        typ: "Bearer",
        iss: issuer,
        aud,
        azp: caller,
        iat: now,
        exp: now + 300,
        scope: `aud-${aud}`,
        ...(userId
          ? { sub: userId }
          : { sub: `service-account:${caller}`, client_id: caller }),
        ...claims,
      });
    },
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

/**
 * A stand-in for `ServiceTokenClient` in unit tests that call another service:
 * no Keycloak, just recognizable tokens. `audienceOf()` reads the target back
 * from a request's headers, `userTokenOf()` the user token an exchange was for.
 */
export function fakeServiceTokens(): ServiceTokenClient & {
  audienceOf(headers: HeadersInit | undefined): string | undefined;
  userTokenOf(headers: HeadersInit | undefined): string | undefined;
} {
  const fake = {
    async authHeader(audience: string) {
      return { authorization: `Bearer service-token:${audience}` };
    },
    async authHeaderFor(audience: string, userAccessToken: string) {
      return {
        authorization: `Bearer exchanged-token:${audience}:${userAccessToken}`,
      };
    },
    audienceOf: (headers: HeadersInit | undefined) => parse(headers)?.audience,
    userTokenOf: (headers: HeadersInit | undefined) =>
      parse(headers)?.userToken,
  };
  return fake as unknown as ReturnType<typeof fakeServiceTokens>;
}

function parse(
  headers: HeadersInit | undefined,
): { audience: string; userToken?: string } | undefined {
  const auth = new Headers(headers).get("authorization") ?? "";
  const match =
    /^Bearer (?:service-token:([^:]+)|exchanged-token:([^:]+):(.+))$/.exec(
      auth,
    );
  if (!match) return undefined;
  return match[1]
    ? { audience: match[1] }
    : { audience: match[2]!, userToken: match[3]! };
}
