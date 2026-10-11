import { AuthzConfigError, resolveAuthzOptions } from "../src";
import { TOKEN_URL } from "./helpers";

describe("resolveAuthzOptions", () => {
  const env = {
    OIDC_CLIENT_SECRET: "keycloak-generated-secret",
    OIDC_JWKS_URL:
      "http://keycloak.test/realms/nexus/protocol/openid-connect/certs",
    ALLOWED_CALLERS: " nexus-plants , nexus-files,, ",
  };

  it("reads the callers from the environment", () => {
    expect(resolveAuthzOptions({ serviceName: "nexus-todos" }, env)).toEqual({
      serviceName: "nexus-todos",
      clientSecret: "",
      tokenUrl: "",
      allowedCallers: ["nexus-plants", "nexus-files"],
    });
  });

  it("reads the client secret and derives the token URL for a calling service", () => {
    expect(
      resolveAuthzOptions(
        { serviceName: "nexus-files", callsServices: true },
        env,
      ),
    ).toMatchObject({
      clientSecret: "keycloak-generated-secret",
      tokenUrl: TOKEN_URL,
    });
  });

  it("prefers OIDC_TOKEN_URL over the derived one", () => {
    expect(
      resolveAuthzOptions(
        { serviceName: "nexus-files", callsServices: true },
        { ...env, OIDC_TOKEN_URL: "http://other.test/token" },
      ).tokenUrl,
    ).toBe("http://other.test/token");
  });

  it("prefers explicit options over the environment", () => {
    const resolved = resolveAuthzOptions(
      {
        serviceName: "nexus-files",
        callsServices: true,
        clientSecret: "explicit",
        tokenUrl: "http://explicit.test/token",
        allowedCallers: ["nexus-meals"],
      },
      env,
    );
    expect(resolved.clientSecret).toBe("explicit");
    expect(resolved.tokenUrl).toBe("http://explicit.test/token");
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
    ["the secret is missing", { ...env, OIDC_CLIENT_SECRET: undefined }],
    ["the secret is blank", { ...env, OIDC_CLIENT_SECRET: " " }],
    [
      "the secret is a placeholder",
      { ...env, OIDC_CLIENT_SECRET: "change-me" },
    ],
    [
      "there is no token URL",
      { ...env, OIDC_JWKS_URL: undefined, OIDC_TOKEN_URL: undefined },
    ],
    ["the token URL is not a URL", { ...env, OIDC_TOKEN_URL: "keycloak" }],
  ])("throws for a calling service when %s", (_case, badEnv) => {
    expect(() =>
      resolveAuthzOptions(
        { serviceName: "nexus-files", callsServices: true },
        badEnv,
      ),
    ).toThrow(AuthzConfigError);
  });

  it("needs no client secret for a service that only receives calls", () => {
    expect(() =>
      resolveAuthzOptions({ serviceName: "nexus-user" }, {}),
    ).not.toThrow();
  });

  it("throws when the service name is blank", () => {
    expect(() => resolveAuthzOptions({ serviceName: " " }, env)).toThrow(
      AuthzConfigError,
    );
  });

  it("reports every problem at once", () => {
    expect(() =>
      resolveAuthzOptions({ serviceName: "", callsServices: true }, {}),
    ).toThrow(
      /serviceName is empty; OIDC_CLIENT_SECRET is not set; OIDC_TOKEN_URL is not set/,
    );
  });
});
