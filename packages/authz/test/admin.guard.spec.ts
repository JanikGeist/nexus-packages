import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import {
  AccessTokenVerifier,
  ACCESS_TOKEN_HEADER,
  AdminGuard,
  ForwardedIdentityGuard,
} from "../src";
import { createTestOidc, type TestOidc } from "../src/testing";
import { makeContext } from "./helpers";

describe("AdminGuard", () => {
  let oidc: TestOidc;
  let guard: AdminGuard;

  beforeAll(async () => {
    oidc = await createTestOidc();
    guard = new AdminGuard(
      new ForwardedIdentityGuard(new AccessTokenVerifier(oidc.config)),
    );
  });

  it("rejects an unauthenticated request with 401", async () => {
    const { ctx } = makeContext({});
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it("rejects a user without ROLE_ADMIN with 403", async () => {
    const { ctx } = makeContext(
      await oidc.headers({ userId: "u1", roles: ["ROLE_USER"] }),
    );
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it("goes by the token's roles, not the groups header", async () => {
    const { ctx } = makeContext({
      ...(await oidc.headers({ userId: "u1", roles: ["ROLE_USER"] })),
      "x-auth-request-groups": "role:ROLE_ADMIN,role:ROLE_USER",
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it("lets an admin through and attaches the identity", async () => {
    const { ctx, req } = makeContext({
      [ACCESS_TOKEN_HEADER]: await oidc.token({
        userId: "u1",
        roles: ["ROLE_ADMIN", "ROLE_USER"],
      }),
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req["identity"]).toMatchObject({ userId: "u1" });
  });
});
