import type { ExecutionContext } from "@nestjs/common";
import type { ResolvedAuthzOptions } from "../src";

export const SECRET = "test-secret-at-least-32-bytes-long!!";
export const ISSUER = "http://auth.test";

export function makeOptions(
  overrides: Partial<ResolvedAuthzOptions> = {},
): ResolvedAuthzOptions {
  return {
    serviceName: "nexus-test",
    secret: SECRET,
    issuer: ISSUER,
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
