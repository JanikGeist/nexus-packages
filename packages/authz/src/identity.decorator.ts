import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from "@nestjs/common";
import type { DelegatedRequest } from "./delegation.guard";
import type { Identity, IdentifiedRequest } from "./identity";

/** Injects the `Identity` set by `ForwardedIdentityGuard` or `AdminGuard`. */
export const CurrentIdentity = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Identity =>
    ctx.switchToHttp().getRequest<IdentifiedRequest>().identity,
);

/**
 * Injects the user a delegated call is made on behalf of (the token's `sub`).
 * Use with `DelegationGuard`; a token without `sub` gets a 401, so a route that
 * acts for a user never falls back to an id from the body.
 */
export const DelegatedUserId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const userId = ctx.switchToHttp().getRequest<DelegatedRequest>()
      .delegation?.userId;
    if (!userId) {
      throw new UnauthorizedException("Delegation token names no user");
    }
    return userId;
  },
);
