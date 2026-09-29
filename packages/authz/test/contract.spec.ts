import { DelegationGuard } from "../src";
import { makeContext, makeOptions } from "./helpers";

/**
 * Pins the delegation token wire format. During a rollout, services still on
 * their own copy of the auth code and nexus-user (PHP, lcobucci/jwt) must keep
 * interoperating with this package, so this fixture must keep verifying:
 *
 *   header  {"alg":"HS256","typ":"JWT"}
 *   payload {"caller":"nexus-plants","iat":1790000000,"exp":1790000060,"iss":"http://auth.test"}
 *   secret  "test-secret-at-least-32-bytes-long!!"
 *
 * If this test has to change, the token format changed: every consumer,
 * including nexus-user's DelegationJwtAuthenticator, needs a coordinated release.
 */
const FIXTURE_TOKEN =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjYWxsZXIiOiJuZXh1cy1wbGFudHMiLCJpYXQiOjE3OTAwMDAwMDAsImV4cCI6MTc5MDAwMDA2MCwiaXNzIjoiaHR0cDovL2F1dGgudGVzdCJ9.SK7L6pg5eOgC_X_yzP_4efeBIk7fFy6gzPi9yDFp4Rg";
const ISSUED_AT_MS = 1_790_000_000_000;

describe("delegation token contract", () => {
  const guard = new DelegationGuard(
    makeOptions({ allowedCallers: ["nexus-plants"] }),
  );

  afterEach(() => {
    jest.useRealTimers();
  });

  it("accepts a token in the pinned format while it is valid", () => {
    jest.useFakeTimers({ now: ISSUED_AT_MS + 10_000 });
    const { ctx, req } = makeContext({
      authorization: `Bearer ${FIXTURE_TOKEN}`,
    });
    expect(guard.canActivate(ctx)).toBe(true);
    expect(req["delegation"]).toEqual({ caller: "nexus-plants" });
  });

  it("rejects it once the 60s lifetime plus 30s tolerance has passed", () => {
    jest.useFakeTimers({ now: ISSUED_AT_MS + 91_000 });
    const { ctx } = makeContext({ authorization: `Bearer ${FIXTURE_TOKEN}` });
    expect(() => guard.canActivate(ctx)).toThrow();
  });
});
