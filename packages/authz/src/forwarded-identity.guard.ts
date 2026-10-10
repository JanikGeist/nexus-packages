import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { IdentifiedRequest } from "./identity";
import { AccessTokenVerifier } from "./oidc";

/** Set by Traefik from oauth2-proxy's auth response, on both the cookie and the bearer path. */
export const ACCESS_TOKEN_HEADER = "x-auth-request-access-token";

/**
 * Authenticates a user-facing request by the Keycloak access token oauth2-proxy
 * passes along (X-Auth-Request-Access-Token), verified against the realm's keys,
 * and attaches the identity from its claims as `req.identity`.
 *
 * The X-Auth-Request-* identity headers are no longer trusted on their own: a
 * container on the network could send any of them. They are only compared, and a
 * request whose X-Auth-Request-User names someone else than the token is refused.
 */
@Injectable()
export class ForwardedIdentityGuard implements CanActivate {
  constructor(private readonly verifier: AccessTokenVerifier) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<IdentifiedRequest>();

    const token = req.headers[ACCESS_TOKEN_HEADER];
    if (!token || typeof token !== "string") {
      throw new UnauthorizedException("Missing access token");
    }

    const identity = await this.verifier.verify(token);

    const claimedUser = req.headers["x-auth-request-user"];
    if (claimedUser !== undefined && claimedUser !== identity.userId) {
      throw new UnauthorizedException("Identity headers don't match the token");
    }

    req.identity = identity;
    return true;
  }
}
