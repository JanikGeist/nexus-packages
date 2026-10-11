import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import {
  ACCESS_TOKEN_HEADER,
  ForwardedIdentityGuard,
} from "./forwarded-identity.guard";
import type { IdentifiedRequest } from "./identity";
import {
  ServiceTokenGuard,
  type DelegatedRequest,
} from "./service-token.guard";

/**
 * For user routes that another service may also call as the user (delegation).
 * Accepts either the browser's token, exactly as `ForwardedIdentityGuard` does,
 * or, when there is none, a token a service in `ALLOWED_CALLERS` got by
 * exchanging the user's token for this service (RFC 8693: `aud` = this service,
 * `sub` = the user), checked as `ServiceTokenGuard` does. Either way
 * `req.identity` is the user; a delegated identity carries no roles, email or
 * username, since the exchanged token has none.
 *
 * A service's own token (client credentials) names no user and gets a 401.
 */
@Injectable()
export class DelegatedIdentityGuard implements CanActivate {
  constructor(
    private readonly forwarded: ForwardedIdentityGuard,
    private readonly serviceTokens: ServiceTokenGuard,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx
      .switchToHttp()
      .getRequest<IdentifiedRequest & Partial<DelegatedRequest>>();

    if (req.headers[ACCESS_TOKEN_HEADER] !== undefined) {
      return this.forwarded.canActivate(ctx);
    }
    if (req.headers["authorization"] === undefined) {
      throw new UnauthorizedException("Missing access token");
    }

    await this.serviceTokens.canActivate(ctx);
    const userId = req.delegation?.userId;
    if (!userId) {
      throw new UnauthorizedException("Service token names no user");
    }
    req.identity = { userId, email: "", username: "", roles: [] };
    return true;
  }
}
