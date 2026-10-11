import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import {
  AccessTokenVerifier,
  DelegatedIdentityGuard,
  ForwardedIdentityGuard,
  ServiceTokenGuard,
} from "../src";
import { createTestOidc, type TestOidc } from "../src/testing";
import { makeContext, makeOptions } from "./helpers";

const SELF = "nexus-test";
const USER = "9b2f6a3e-1c4d-4e5f-8a7b-0c1d2e3f4a5b";

describe("DelegatedIdentityGuard", () => {
  let oidc: TestOidc;
  let guard: DelegatedIdentityGuard;

  beforeAll(async () => {
    oidc = await createTestOidc();
    guard = new DelegatedIdentityGuard(
      new ForwardedIdentityGuard(new AccessTokenVerifier(oidc.config)),
      new ServiceTokenGuard(
        makeOptions({ allowedCallers: ["nexus-vacations"] }),
        oidc.config,
      ),
    );
  });

  it("takes the user from the browser's token, as ForwardedIdentityGuard does", async () => {
    const { ctx, req } = makeContext(
      await oidc.headers({ userId: USER, roles: ["ROLE_USER"] }),
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req["identity"]).toMatchObject({
      userId: USER,
      roles: ["ROLE_USER"],
    });
  });

  it("takes the user from a token an allowed service exchanged for it", async () => {
    const token = await oidc.serviceToken("nexus-vacations", SELF, {
      userId: USER,
    });
    const { ctx, req } = makeContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req["identity"]).toEqual({
      userId: USER,
      email: "",
      username: "",
      roles: [],
    });
  });

  it("refuses a service's own token, which names no user", async () => {
    const token = await oidc.serviceToken("nexus-vacations", SELF);
    const { ctx } = makeContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it("refuses an exchanged token from a caller that isn't allowed", async () => {
    const token = await oidc.serviceToken("nexus-meals", SELF, {
      userId: USER,
    });
    const { ctx } = makeContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it("refuses an exchanged token for another service", async () => {
    const token = await oidc.serviceToken("nexus-vacations", "nexus-user", {
      userId: USER,
    });
    const { ctx } = makeContext({ authorization: `Bearer ${token}` });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it("never falls back to the bearer token when the browser's token is invalid", async () => {
    const delegated = await oidc.serviceToken("nexus-vacations", SELF, {
      userId: USER,
    });
    const { ctx } = makeContext({
      "x-auth-request-access-token": "forged",
      authorization: `Bearer ${delegated}`,
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it("refuses a request without any token", async () => {
    await expect(guard.canActivate(makeContext({}).ctx)).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
