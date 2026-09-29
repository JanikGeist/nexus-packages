import { AuthzConfigError, resolveAuthzOptions } from "../src";
import { ISSUER, SECRET } from "./helpers";

describe("resolveAuthzOptions", () => {
  const env = {
    INTERNAL_JWT_SECRET: SECRET,
    INTERNAL_JWT_ISSUER: ISSUER,
    ALLOWED_CALLERS: " nexus-plants , nexus-files,, ",
  };

  it("reads secret, issuer and callers from the environment", () => {
    expect(resolveAuthzOptions({ serviceName: "nexus-todos" }, env)).toEqual({
      serviceName: "nexus-todos",
      secret: SECRET,
      issuer: ISSUER,
      allowedCallers: ["nexus-plants", "nexus-files"],
    });
  });

  it("prefers explicit options over the environment", () => {
    const resolved = resolveAuthzOptions(
      {
        serviceName: "nexus-todos",
        secret: "another-secret-that-is-32-bytes-long",
        issuer: "http://other",
        allowedCallers: ["nexus-meals"],
      },
      env,
    );
    expect(resolved.secret).toBe("another-secret-that-is-32-bytes-long");
    expect(resolved.issuer).toBe("http://other");
    expect(resolved.allowedCallers).toEqual(["nexus-meals"]);
  });

  it("treats a missing ALLOWED_CALLERS as an empty list", () => {
    const withoutCallers = { ...env, ALLOWED_CALLERS: undefined };
    expect(
      resolveAuthzOptions({ serviceName: "nexus-todos" }, withoutCallers)
        .allowedCallers,
    ).toEqual([]);
  });

  it.each([
    ["the secret is missing", { ...env, INTERNAL_JWT_SECRET: undefined }],
    ["the secret is too short", { ...env, INTERNAL_JWT_SECRET: "short" }],
    [
      "the secret is a placeholder",
      { ...env, INTERNAL_JWT_SECRET: "change-me-at-least-32-bytes-long" },
    ],
    ["the issuer is missing", { ...env, INTERNAL_JWT_ISSUER: undefined }],
    ["the issuer is blank", { ...env, INTERNAL_JWT_ISSUER: "  " }],
  ])("throws when %s", (_case, badEnv) => {
    expect(() =>
      resolveAuthzOptions({ serviceName: "nexus-todos" }, badEnv),
    ).toThrow(AuthzConfigError);
  });

  it("throws when the service name is blank", () => {
    expect(() => resolveAuthzOptions({ serviceName: " " }, env)).toThrow(
      AuthzConfigError,
    );
  });

  it("reports every problem at once", () => {
    expect(() =>
      resolveAuthzOptions({ serviceName: "nexus-todos" }, {}),
    ).toThrow(/INTERNAL_JWT_SECRET is not set; INTERNAL_JWT_ISSUER is not set/);
  });
});
