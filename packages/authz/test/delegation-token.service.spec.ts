import * as jwt from "jsonwebtoken";
import { DelegationGuard, DelegationTokenService } from "../src";
import { ISSUER, SECRET, makeContext, makeOptions } from "./helpers";

describe("DelegationTokenService", () => {
  const service = new DelegationTokenService(
    makeOptions({ serviceName: "nexus-todos" }),
  );

  it("signs an HS256 token with caller, issuer, audience and a 60s lifetime", () => {
    const decoded = jwt.decode(service.sign("nexus-user"), { complete: true });
    expect(decoded?.header.alg).toBe("HS256");
    const payload = decoded?.payload as jwt.JwtPayload;
    expect(payload["caller"]).toBe("nexus-todos");
    expect(payload.iss).toBe(ISSUER);
    expect(payload.aud).toBe("nexus-user");
    expect(payload.sub).toBeUndefined();
    expect(payload.exp! - payload.iat!).toBe(60);
    expect(() => jwt.verify(service.sign("nexus-user"), SECRET)).not.toThrow();
  });

  it("names the user in sub when the call is on their behalf", () => {
    const payload = jwt.decode(
      service.sign("nexus-sharing", { userId: "user-1" }),
    ) as jwt.JwtPayload;
    expect(payload.sub).toBe("user-1");
  });

  it("builds a Bearer authorization header", () => {
    expect(service.authHeader("nexus-user").authorization).toMatch(
      /^Bearer [\w-]+\./,
    );
  });

  it("round-trips through DelegationGuard", () => {
    const guard = new DelegationGuard(
      makeOptions({
        serviceName: "nexus-sharing",
        allowedCallers: ["nexus-todos"],
      }),
    );
    const { ctx, req } = makeContext(
      service.authHeader("nexus-sharing", { userId: "user-1" }),
    );
    expect(guard.canActivate(ctx)).toBe(true);
    expect(req["delegation"]).toEqual({
      caller: "nexus-todos",
      userId: "user-1",
    });
  });

  it("is refused by a service it was not addressed to", () => {
    const guard = new DelegationGuard(
      makeOptions({
        serviceName: "nexus-files",
        allowedCallers: ["nexus-todos"],
      }),
    );
    const { ctx } = makeContext(service.authHeader("nexus-sharing"));
    expect(() => guard.canActivate(ctx)).toThrow();
  });
});
