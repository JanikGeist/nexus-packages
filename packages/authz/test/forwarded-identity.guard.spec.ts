import { UnauthorizedException } from "@nestjs/common";
import { ForwardedIdentityGuard } from "../src";
import { makeContext } from "./helpers";

describe("ForwardedIdentityGuard", () => {
  const guard = new ForwardedIdentityGuard();

  it("rejects a request without x-auth-request-user", () => {
    const { ctx } = makeContext({});
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("rejects an empty x-auth-request-user", () => {
    const { ctx } = makeContext({ "x-auth-request-user": "" });
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("rejects a duplicated x-auth-request-user header", () => {
    const { ctx } = makeContext({ "x-auth-request-user": ["a", "b"] });
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("attaches the identity, including roles", () => {
    const { ctx, req } = makeContext({
      "x-auth-request-user": "user-abc",
      "x-auth-request-email": "alice@example.com",
      "x-auth-request-preferred-username": "alice",
      "x-auth-request-groups": "role:ROLE_USER,role:ROLE_ADMIN",
    });
    expect(guard.canActivate(ctx)).toBe(true);
    expect(req["identity"]).toEqual({
      userId: "user-abc",
      email: "alice@example.com",
      username: "alice",
      roles: ["ROLE_USER", "ROLE_ADMIN"],
    });
  });

  it("uses empty values for absent optional headers", () => {
    const { ctx, req } = makeContext({ "x-auth-request-user": "user-abc" });
    guard.canActivate(ctx);
    expect(req["identity"]).toEqual({
      userId: "user-abc",
      email: "",
      username: "",
      roles: [],
    });
  });
});
