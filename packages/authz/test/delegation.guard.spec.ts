import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import { DelegationGuard } from "../src";
import { ISSUER, SECRET, makeContext, makeOptions } from "./helpers";

/** `makeOptions()`'s service name: tokens must be addressed to it. */
const AUDIENCE = "nexus-test";

function makeToken(payload: object, overrides: jwt.SignOptions = {}) {
  return jwt.sign(payload, SECRET, {
    algorithm: "HS256",
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: 60,
    ...overrides,
  });
}

function bearer(token: string) {
  return makeContext({ authorization: `Bearer ${token}` });
}

describe("DelegationGuard", () => {
  const guard = new DelegationGuard(
    makeOptions({ allowedCallers: ["nexus-plants", "nexus-files"] }),
  );

  it("rejects a request without an Authorization header", () => {
    const { ctx } = makeContext({});
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("rejects a non-Bearer Authorization header", () => {
    const { ctx } = makeContext({ authorization: "Token abc" });
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("rejects a malformed token", () => {
    expect(() => guard.canActivate(bearer("not-a-jwt").ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a token signed with another secret", () => {
    const token = jwt.sign({ caller: "nexus-plants" }, "x".repeat(40), {
      algorithm: "HS256",
      issuer: ISSUER,
      audience: AUDIENCE,
      expiresIn: 60,
    });
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a token from another issuer", () => {
    const token = makeToken(
      { caller: "nexus-plants" },
      { issuer: "http://evil" },
    );
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a token signed with another algorithm", () => {
    const token = makeToken({ caller: "nexus-plants" }, { algorithm: "HS512" });
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects an unsigned token", () => {
    const token = jwt.sign(
      { caller: "nexus-plants", iss: ISSUER, aud: AUDIENCE },
      "",
      {
        algorithm: "none",
      },
    );
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a token without exp", () => {
    const token = jwt.sign({ caller: "nexus-plants" }, SECRET, {
      algorithm: "HS256",
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a token without iat", () => {
    const token = jwt.sign(
      { caller: "nexus-plants", exp: Math.floor(Date.now() / 1000) + 60 },
      SECRET,
      {
        algorithm: "HS256",
        issuer: ISSUER,
        audience: AUDIENCE,
        noTimestamp: true,
      },
    );
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a token that lives longer than 60s", () => {
    const token = makeToken({ caller: "nexus-plants" }, { expiresIn: 61 });
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a token addressed to another service", () => {
    const token = makeToken(
      { caller: "nexus-plants" },
      { audience: "nexus-user" },
    );
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a token without an audience", () => {
    const token = jwt.sign({ caller: "nexus-plants" }, SECRET, {
      algorithm: "HS256",
      issuer: ISSUER,
      expiresIn: 60,
    });
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("records the user from sub", () => {
    const { ctx, req } = bearer(
      makeToken({ caller: "nexus-files" }, { subject: "user-1" }),
    );
    expect(guard.canActivate(ctx)).toBe(true);
    expect(req["delegation"]).toEqual({
      caller: "nexus-files",
      userId: "user-1",
    });
  });

  it("ignores a roles claim", () => {
    const { ctx, req } = bearer(
      makeToken({ caller: "nexus-files", roles: ["ROLE_ADMIN"] }),
    );
    expect(guard.canActivate(ctx)).toBe(true);
    expect(req["delegation"]).toEqual({ caller: "nexus-files" });
  });

  it("rejects a token that expired beyond the clock tolerance", () => {
    const token = makeToken({ caller: "nexus-plants" }, { expiresIn: -31 });
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      UnauthorizedException,
    );
  });

  it("accepts a token that expired within the 30s clock tolerance", () => {
    const token = makeToken({ caller: "nexus-plants" }, { expiresIn: -20 });
    expect(guard.canActivate(bearer(token).ctx)).toBe(true);
  });

  it("accepts an allowed caller and records it on the request", () => {
    const { ctx, req } = bearer(makeToken({ caller: "nexus-files" }));
    expect(guard.canActivate(ctx)).toBe(true);
    expect(req["delegation"]).toEqual({ caller: "nexus-files" });
  });

  it("rejects a caller that is not allowed with 403", () => {
    const token = makeToken({ caller: "nexus-evil" });
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      ForbiddenException,
    );
  });

  it("rejects a token without a caller claim with 403", () => {
    const token = makeToken({});
    expect(() => guard.canActivate(bearer(token).ctx)).toThrow(
      ForbiddenException,
    );
  });

  it("denies every caller when the allow-list is empty", () => {
    const closed = new DelegationGuard(makeOptions({ allowedCallers: [] }));
    const token = makeToken({ caller: "nexus-plants" });
    expect(() => closed.canActivate(bearer(token).ctx)).toThrow(
      ForbiddenException,
    );
  });
});
