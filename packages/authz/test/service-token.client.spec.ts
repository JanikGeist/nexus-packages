import {
  AuthzConfigError,
  ServiceTokenClient,
  ServiceTokenError,
} from "../src";
import { fakeServiceTokens } from "../src/testing";
import { makeOptions, TOKEN_URL } from "./helpers";

type Call = { url: string; params: URLSearchParams };

function setup(
  respond: (params: URLSearchParams) => { status?: number; body: unknown } = (
    params,
  ) => ({
    body: {
      access_token: `token-for-${params.get("scope")}-${params.get("grant_type")}`,
      expires_in: 300,
    },
  }),
) {
  const client = new ServiceTokenClient(
    makeOptions({ serviceName: "nexus-files" }),
  );
  const calls: Call[] = [];
  let now = 1_000_000;
  client.now = () => now;
  client.fetchFn = jest.fn(async (url, init) => {
    const params = new URLSearchParams(String(init?.body));
    calls.push({ url: String(url), params });
    const { status = 200, body } = respond(params);
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return {
    client,
    calls,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("ServiceTokenClient", () => {
  describe("authHeader (the service's own authority)", () => {
    it("asks for a client credentials token scoped to the one target", async () => {
      const { client, calls } = setup();
      await expect(client.authHeader("nexus-sharing")).resolves.toEqual({
        authorization: "Bearer token-for-aud-nexus-sharing-client_credentials",
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe(TOKEN_URL);
      expect(Object.fromEntries(calls[0]!.params)).toEqual({
        grant_type: "client_credentials",
        client_id: "nexus-files",
        client_secret: "test-client-secret",
        scope: "aud-nexus-sharing",
      });
    });

    it("reuses the token until a minute before it expires", async () => {
      const { client, calls, advance } = setup();
      await client.authHeader("nexus-sharing");
      advance(239_000);
      await client.authHeader("nexus-sharing");
      expect(calls).toHaveLength(1);
      advance(1_000);
      await client.authHeader("nexus-sharing");
      expect(calls).toHaveLength(2);
    });

    it("keeps one token per target", async () => {
      const { client, calls } = setup();
      await client.authHeader("nexus-sharing");
      await client.authHeader("nexus-user");
      await client.authHeader("nexus-sharing");
      expect(calls.map((c) => c.params.get("scope"))).toEqual([
        "aud-nexus-sharing",
        "aud-nexus-user",
      ]);
    });

    it("sends one request for concurrent calls", async () => {
      const { client, calls } = setup();
      await Promise.all([
        client.authHeader("nexus-sharing"),
        client.authHeader("nexus-sharing"),
        client.authHeader("nexus-sharing"),
      ]);
      expect(calls).toHaveLength(1);
    });

    it("retries after a failed request instead of caching the failure", async () => {
      let fail = true;
      const { client, calls } = setup(() =>
        fail
          ? { status: 503, body: {} }
          : { body: { access_token: "ok", expires_in: 300 } },
      );
      await expect(client.authHeader("nexus-sharing")).rejects.toThrow(
        ServiceTokenError,
      );
      fail = false;
      await expect(client.authHeader("nexus-sharing")).resolves.toEqual({
        authorization: "Bearer ok",
      });
      expect(calls).toHaveLength(2);
    });

    it("reports Keycloak's refusal without the request", async () => {
      const { client } = setup(() => ({
        status: 400,
        body: {
          error: "invalid_scope",
          error_description: "Invalid scopes: aud-nexus-user",
        },
      }));
      const err = await client.authHeader("nexus-user").catch((e) => e);
      expect(err).toBeInstanceOf(ServiceTokenError);
      expect(err.message).toBe(
        "token request for nexus-user refused (400 invalid_scope: Invalid scopes: aud-nexus-user)",
      );
      expect(err.message).not.toContain("test-client-secret");
    });

    it("refuses a service that wasn't configured to call others", async () => {
      const client = new ServiceTokenClient(
        makeOptions({ clientSecret: "", tokenUrl: "" }),
      );
      await expect(client.authHeader("nexus-user")).rejects.toThrow(
        AuthzConfigError,
      );
    });
  });

  describe("authHeaderFor (the user's authority)", () => {
    it("exchanges the user's token for one addressed to the target", async () => {
      const { client, calls } = setup();
      await expect(
        client.authHeaderFor("nexus-sharing", "user-access-token"),
      ).resolves.toEqual({
        authorization:
          "Bearer token-for-aud-nexus-sharing-urn:ietf:params:oauth:grant-type:token-exchange",
      });
      expect(Object.fromEntries(calls[0]!.params)).toEqual({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: "user-access-token",
        subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        audience: "nexus-sharing",
        client_id: "nexus-files",
        client_secret: "test-client-secret",
        scope: "aud-nexus-sharing",
      });
    });

    it("never caches an exchanged token", async () => {
      const { client, calls } = setup();
      await client.authHeaderFor("nexus-sharing", "user-a");
      await client.authHeaderFor("nexus-sharing", "user-a");
      expect(calls).toHaveLength(2);
    });

    it("fails when Keycloak refuses the exchange", async () => {
      const { client } = setup(() => ({
        status: 403,
        body: {
          error: "access_denied",
          error_description: "Client is not within the token audience",
        },
      }));
      await expect(
        client.authHeaderFor("nexus-sharing", "user-a"),
      ).rejects.toThrow(/Client is not within the token audience/);
    });
  });
});

describe("fakeServiceTokens", () => {
  it("reads the target and the exchanged user token back", async () => {
    const tokens = fakeServiceTokens();
    expect(tokens.audienceOf(await tokens.authHeader("nexus-user"))).toBe(
      "nexus-user",
    );
    const exchanged = await tokens.authHeaderFor("nexus-sharing", "user-jwt");
    expect(tokens.audienceOf(exchanged)).toBe("nexus-sharing");
    expect(tokens.userTokenOf(exchanged)).toBe("user-jwt");
    expect(tokens.audienceOf({ authorization: "Bearer other" })).toBe(
      undefined,
    );
  });
});
