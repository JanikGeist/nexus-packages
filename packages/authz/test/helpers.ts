import type { ExecutionContext } from "@nestjs/common";
import type { ResolvedAuthzOptions } from "../src";

export const TOKEN_URL =
  "http://keycloak.test/realms/nexus/protocol/openid-connect/token";

export function makeOptions(
  overrides: Partial<ResolvedAuthzOptions> = {},
): ResolvedAuthzOptions {
  return {
    serviceName: "nexus-test",
    clientSecret: "test-client-secret",
    tokenUrl: TOKEN_URL,
    allowedCallers: [],
    ...overrides,
  };
}

export function makeContext(
  headers: Record<string, string | string[] | undefined>,
): { ctx: ExecutionContext; req: Record<string, unknown> } {
  const req: Record<string, unknown> = { headers };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { ctx, req };
}
