import { UnauthorizedException } from "@nestjs/common";
import { SignJWT, generateKeyPair } from "jose";
import {
  ACCESS_TOKEN_HEADER,
  AccessTokenVerifier,
  ForwardedIdentityGuard,
} from "../src";
import { createTestOidc, type TestOidc } from "../src/testing";
import { makeContext } from "./helpers";

describe("ForwardedIdentityGuard", () => {
  let oidc: TestOidc;
  let guard: ForwardedIdentityGuard;

  beforeAll(async () => {
    oidc = await createTestOidc();
    guard = new ForwardedIdentityGuard(new AccessTokenVerifier(oidc.config));
  });

  const rejects = async (headers: Record<string, string | string[]>) => {
    const { ctx } = makeContext(headers);
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  };

  it("rejects forged identity headers without a token", async () => {
    await rejects({
      "x-auth-request-user": "user-abc",
      "x-auth-request-groups": "role:ROLE_ADMIN",
    });
  });

  it("rejects a duplicated token header", async () => {
    const token = await oidc.token({ userId: "user-abc" });
    await rejects({ [ACCESS_TOKEN_HEADER]: [token, token] });
  });

  it("rejects a token signed by another key", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    const forged = await new SignJWT({ typ: "Bearer" })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setSubject("user-abc")
      .setIssuer(oidc.config.issuer)
      .setAudience("nexus-api")
      .setExpirationTime("5m")
      .sign(privateKey);
    await rejects({ [ACCESS_TOKEN_HEADER]: forged });
  });

  it("rejects a token whose kid isn't in the realm's key set", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    const forged = await new SignJWT({ typ: "Bearer" })
      .setProtectedHeader({ alg: "RS256", kid: "unknown" })
      .setSubject("user-abc")
      .setIssuer(oidc.config.issuer)
      .setAudience("nexus-api")
      .setExpirationTime("5m")
      .sign(privateKey);
    await rejects({ [ACCESS_TOKEN_HEADER]: forged });
  });

  // Algorithm confusion: a shared-secret or unsigned token must never pass.
  it("rejects an HS256 token", async () => {
    const forged = await new SignJWT({ typ: "Bearer" })
      .setProtectedHeader({ alg: "HS256", kid: "test" })
      .setSubject("user-abc")
      .setIssuer(oidc.config.issuer)
      .setAudience("nexus-api")
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("any-secret-at-least-32-bytes-long!!"));
    await rejects({ [ACCESS_TOKEN_HEADER]: forged });
  });

  it("rejects an unsigned token (alg none)", async () => {
    const b64 = (v: object) =>
      Buffer.from(JSON.stringify(v)).toString("base64url");
    const unsigned = `${b64({ alg: "none", kid: "test" })}.${b64({
      typ: "Bearer",
      sub: "user-abc",
      iss: oidc.config.issuer,
      aud: "nexus-api",
      exp: Math.floor(Date.now() / 1000) + 300,
    })}.`;
    await rejects({ [ACCESS_TOKEN_HEADER]: unsigned });
  });

  it.each([
    ["a token without sub", { sub: undefined }],
    ["another audience", { aud: "oauth2-proxy" }],
    ["another issuer", { iss: "http://evil.test/realms/nexus" }],
    ["an expired token", { exp: Math.floor(Date.now() / 1000) - 120 }],
    ["an ID token", { typ: "ID" }],
  ])("rejects %s", async (_label, claims) => {
    await rejects({
      [ACCESS_TOKEN_HEADER]: await oidc.token({ userId: "user-abc" }, claims),
    });
  });

  it("rejects identity headers that name someone else than the token", async () => {
    await rejects({
      [ACCESS_TOKEN_HEADER]: await oidc.token({ userId: "user-abc" }),
      "x-auth-request-user": "user-xyz",
    });
  });

  it("attaches the identity from the token's claims", async () => {
    const { ctx, req } = makeContext(
      await oidc.headers({
        userId: "user-abc",
        email: "alice@example.com",
        username: "alice",
        roles: ["ROLE_USER", "ROLE_ADMIN", "offline_access"],
      }),
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req["identity"]).toEqual({
      userId: "user-abc",
      email: "alice@example.com",
      username: "alice",
      roles: ["ROLE_USER", "ROLE_ADMIN"],
    });
  });

  it("accepts the token alone, without the identity headers", async () => {
    const { ctx, req } = makeContext({
      [ACCESS_TOKEN_HEADER]: await oidc.token({ userId: "user-abc" }),
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req["identity"]).toMatchObject({ userId: "user-abc" });
  });
});
