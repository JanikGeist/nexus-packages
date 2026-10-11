import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from "jose";
import { ServiceTokenGuard } from "../src";
import { createTestOidc, type TestOidc } from "../src/testing";
import { makeContext, makeOptions } from "./helpers";

/** `makeOptions()`'s service name: tokens must be addressed to it. */
const SELF = "nexus-test";
const USER = "9b2f6a3e-1c4d-4e5f-8a7b-0c1d2e3f4a5b";

describe("ServiceTokenGuard", () => {
  let oidc: TestOidc;
  let guard: ServiceTokenGuard;

  beforeAll(async () => {
    oidc = await createTestOidc();
    guard = new ServiceTokenGuard(
      makeOptions({ allowedCallers: ["nexus-files", "nexus-vacations"] }),
      oidc.config,
    );
  });

  const bearer = (token: string) =>
    makeContext({ authorization: `Bearer ${token}` });

  it("accepts the caller's own token and names no user", async () => {
    const { ctx, req } = bearer(await oidc.serviceToken("nexus-files", SELF));
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req["delegation"]).toEqual({ caller: "nexus-files" });
  });

  it("names the user of an exchanged token", async () => {
    const { ctx, req } = bearer(
      await oidc.serviceToken("nexus-vacations", SELF, { userId: USER }),
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req["delegation"]).toEqual({
      caller: "nexus-vacations",
      userId: USER,
    });
  });

  it("accepts a single audience given as an array", async () => {
    const token = await oidc.serviceToken("nexus-files", SELF, {
      claims: { aud: [SELF] },
    });
    await expect(guard.canActivate(bearer(token).ctx)).resolves.toBe(true);
  });

  it("refuses a caller that isn't allowed", async () => {
    const token = await oidc.serviceToken("nexus-meals", SELF);
    await expect(guard.canActivate(bearer(token).ctx)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it("denies everyone when no caller is allowed", async () => {
    const closed = new ServiceTokenGuard(makeOptions(), oidc.config);
    const token = await oidc.serviceToken("nexus-files", SELF);
    await expect(closed.canActivate(bearer(token).ctx)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it.each([
    ["no Authorization header", {}],
    ["a non-Bearer header", { authorization: "Token abc" }],
    ["a malformed token", { authorization: "Bearer not-a-jwt" }],
  ])("refuses %s", async (_case, headers) => {
    await expect(guard.canActivate(makeContext(headers).ctx)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it.each([
    ["addressed to another service", { aud: "nexus-user" }],
    ["addressed to several services", { aud: [SELF, "nexus-user"] }],
    ["from another issuer", { iss: "http://evil.test/realms/nexus" }],
    ["expired", { exp: Math.floor(Date.now() / 1000) - 120 }],
    ["not an access token", { typ: "Refresh" }],
    ["without azp", { azp: undefined }],
    ["without exp", { exp: undefined }],
  ])("refuses a token %s", async (_case, claims) => {
    const token = await oidc.serviceToken("nexus-files", SELF, { claims });
    await expect(guard.canActivate(bearer(token).ctx)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("refuses a user's browser token, which is addressed to nexus-api", async () => {
    const token = await oidc.token({ userId: USER });
    await expect(guard.canActivate(bearer(token).ctx)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("treats a token whose client_id isn't its azp as naming a user", async () => {
    // client_id is only trusted to mark the caller's own token.
    const { ctx, req } = bearer(
      await oidc.serviceToken("nexus-files", SELF, {
        userId: USER,
        claims: { client_id: "nexus-vacations" },
      }),
    );
    await guard.canActivate(ctx);
    expect(req["delegation"]).toEqual({ caller: "nexus-files", userId: USER });
  });

  it("refuses a token signed by another key", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      typ: "Bearer",
      iss: oidc.config.issuer,
      aud: SELF,
      azp: "nexus-files",
      client_id: "nexus-files",
      sub: "x",
      iat: now,
      exp: now + 300,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .sign(privateKey);
    await expect(guard.canActivate(bearer(token).ctx)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("refuses an HS256 token keyed with the public key", async () => {
    const { publicKey } = await generateKeyPair("RS256", { extractable: true });
    const jwk = await exportJWK(publicKey);
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      typ: "Bearer",
      iss: oidc.config.issuer,
      aud: SELF,
      azp: "nexus-files",
      sub: "x",
      exp: now + 300,
    })
      .setProtectedHeader({ alg: "HS256", kid: "test" })
      .sign(new TextEncoder().encode(JSON.stringify(jwk)));
    await expect(guard.canActivate(bearer(token).ctx)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("refuses an unsigned token", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = new UnsecuredJWT({
      typ: "Bearer",
      azp: "nexus-files",
      client_id: "nexus-files",
      sub: "x",
    })
      .setIssuer(oidc.config.issuer)
      .setAudience(SELF)
      .setExpirationTime(now + 300)
      .encode();
    await expect(guard.canActivate(bearer(token).ctx)).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
