import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { Identity, IdentifiedRequest } from "./identity";

/** Injects the `Identity` set by `ForwardedIdentityGuard` or `AdminGuard`. */
export const CurrentIdentity = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Identity =>
    ctx.switchToHttp().getRequest<IdentifiedRequest>().identity,
);
