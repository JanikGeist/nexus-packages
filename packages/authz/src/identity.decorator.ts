import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from "@nestjs/common";
import type { DelegatedRequest } from "./service-token.guard";
import type { Identity, IdentifiedRequest } from "./identity";

/** Injects the `Identity` set by `ForwardedIdentityGuard` or `AdminGuard`. */
export const CurrentIdentity = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Identity =>
    ctx.switchToHttp().getRequest<IdentifiedRequest>().identity,
);

/**
 * Injects the user a delegated call acts as: the `sub` of a token the caller got
 * by exchanging that user's token. Use with `ServiceTokenGuard`; the caller's own
 * token names no user and gets a 401, so a route that acts as a user never falls
 * back to an id from the body.
 */
export const DelegatedUserId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const userId = ctx.switchToHttp().getRequest<DelegatedRequest>()
      .delegation?.userId;
    if (!userId) {
      throw new UnauthorizedException("Service token names no user");
    }
    return userId;
  },
);
