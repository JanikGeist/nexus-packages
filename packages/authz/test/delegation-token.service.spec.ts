import * as jwt from "jsonwebtoken";
import { DelegationGuard, DelegationTokenService } from "../src";
import { ISSUER, SECRET, makeContext, makeOptions } from "./helpers";

describe("DelegationTokenService", () => {
  const service = new DelegationTokenService(
    makeOptions({ serviceName: "nexus-todos" }),
  );

  it("signs an HS256 token with caller, issuer and a 60s lifetime", () => {
    const decoded = jwt.decode(service.sign(), { complete: true });
    expect(decoded?.header.alg).toBe("HS256");
    const payload = decoded?.payload as jwt.JwtPayload;
    expect(payload["caller"]).toBe("nexus-todos");
    expect(payload.iss).toBe(ISSUER);
    expect(payload.exp! - payload.iat!).toBe(60);
    expect(() => jwt.verify(service.sign(), SECRET)).not.toThrow();
  });

  it("builds a Bearer authorization header", () => {
    expect(service.authHeader().authorization).toMatch(/^Bearer [\w-]+\./);
  });

  it("round-trips through DelegationGuard", () => {
    const guard = new DelegationGuard(
      makeOptions({ allowedCallers: ["nexus-todos"] }),
    );
    const { ctx, req } = makeContext(service.authHeader());
    expect(guard.canActivate(ctx)).toBe(true);
    expect(req["delegation"]).toEqual({ caller: "nexus-todos" });
  });
});
