import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { AdminGuard, ForwardedIdentityGuard } from "../src";
import { makeContext } from "./helpers";

describe("AdminGuard", () => {
  const guard = new AdminGuard(new ForwardedIdentityGuard());

  it("rejects an unauthenticated request with 401", () => {
    const { ctx } = makeContext({});
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("rejects a user without ROLE_ADMIN with 403", () => {
    const { ctx } = makeContext({
      "x-auth-request-user": "u1",
      "x-auth-request-groups": "role:ROLE_USER",
    });
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it("lets an admin through and attaches the identity", () => {
    const { ctx, req } = makeContext({
      "x-auth-request-user": "u1",
      "x-auth-request-groups": "role:ROLE_ADMIN,role:ROLE_USER",
    });
    expect(guard.canActivate(ctx)).toBe(true);
    expect(req["identity"]).toMatchObject({ userId: "u1" });
  });
});
