import { Inject, Injectable } from "@nestjs/common";
import type { ResolvedAuthzOptions } from "./authz-options";
import { AUTHZ_OPTIONS, AuthzConfigError } from "./authz-options";

const TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";
const ACCESS_TOKEN = "urn:ietf:params:oauth:token-type:access_token";
/** A cached token is renewed this long before it expires. */
export const SERVICE_TOKEN_RENEW_SECONDS = 60;
const REQUEST_TIMEOUT_MS = 5000;

/** The client scope that adds `aud=<service>` (nexus-infra `services-realm.sh`). */
export function audienceScope(audience: string): string {
  return `aud-${audience}`;
}

export class ServiceTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceTokenError";
  }
}

interface CachedToken {
  token: string;
  renewAt: number;
}

type Fetch = typeof fetch;

/**
 * Gets Keycloak access tokens for calls to other services, each addressed to
 * exactly one target (`aud`), with this service as `azp`.
 *
 * - `authHeader(target)`: the service's own authority (OAuth client
 *   credentials). Cached per target until shortly before it expires.
 * - `authHeaderFor(target, userToken)`: the signed-in user's authority, for a
 *   call that acts as that user (delegation). Exchanges the user's access token
 *   (RFC 8693) for one with `sub` = the user. Not cached: it is bound to the
 *   user's token, and only a few calls need it.
 *
 * A call that tells another service a fact about this service's own resource
 * (e.g. who owns it) uses `authHeader`: it is this service's statement, with the
 * user id as data in the body.
 */
@Injectable()
export class ServiceTokenClient {
  private readonly cache = new Map<string, CachedToken>();
  private readonly pending = new Map<string, Promise<CachedToken>>();
  /** Replaced in tests. */
  fetchFn: Fetch = (...args) => fetch(...args);
  now: () => number = () => Date.now();

  constructor(
    @Inject(AUTHZ_OPTIONS) private readonly options: ResolvedAuthzOptions,
  ) {}

  /** `{ authorization: "Bearer <token>" }` with this service's own token for `audience`. */
  async authHeader(audience: string): Promise<{ authorization: string }> {
    return { authorization: `Bearer ${await this.token(audience)}` };
  }

  /**
   * `{ authorization: "Bearer <token>" }` acting as the user whose access token
   * (`X-Auth-Request-Access-Token`) is passed, for `audience` only.
   */
  async authHeaderFor(
    audience: string,
    userAccessToken: string,
  ): Promise<{ authorization: string }> {
    const { token } = await this.request(audience, {
      grant_type: TOKEN_EXCHANGE,
      subject_token: userAccessToken,
      subject_token_type: ACCESS_TOKEN,
      requested_token_type: ACCESS_TOKEN,
      audience,
    });
    return { authorization: `Bearer ${token}` };
  }

  private async token(audience: string): Promise<string> {
    const cached = this.cache.get(audience);
    if (cached && cached.renewAt > this.now()) return cached.token;

    // One request per target at a time, however many calls are waiting.
    let pending = this.pending.get(audience);
    if (!pending) {
      pending = this.request(audience, { grant_type: "client_credentials" })
        .then((fresh) => {
          this.cache.set(audience, fresh);
          return fresh;
        })
        .finally(() => this.pending.delete(audience));
      this.pending.set(audience, pending);
    }
    return (await pending).token;
  }

  private async request(
    audience: string,
    params: Record<string, string>,
  ): Promise<CachedToken> {
    const { serviceName, clientSecret, tokenUrl } = this.options;
    if (clientSecret === "" || tokenUrl === "") {
      throw new AuthzConfigError([
        `${serviceName} calls other services: set callsServices in AuthzModule.forRoot()`,
      ]);
    }

    const requestedAt = this.now();
    let response: Response;
    try {
      response = await this.fetchFn(tokenUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          ...params,
          client_id: serviceName,
          client_secret: clientSecret,
          scope: audienceScope(audience),
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new ServiceTokenError(
        `token request for ${audience} failed: ${(err as Error).message}`,
      );
    }

    const body = (await response.json().catch(() => ({}))) as {
      access_token?: unknown;
      expires_in?: unknown;
      error?: unknown;
      error_description?: unknown;
    };
    if (!response.ok || typeof body.access_token !== "string") {
      // Keycloak's error fields only; the request (with the secret) is never logged.
      const reason = [body.error, body.error_description]
        .filter((v) => typeof v === "string")
        .join(": ");
      throw new ServiceTokenError(
        `token request for ${audience} refused (${response.status}${reason ? ` ${reason}` : ""})`,
      );
    }

    const lifetime = typeof body.expires_in === "number" ? body.expires_in : 0;
    return {
      token: body.access_token,
      renewAt:
        requestedAt +
        Math.max(0, lifetime - SERVICE_TOKEN_RENEW_SECONDS) * 1000,
    };
  }
}
