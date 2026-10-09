import { UnauthorizedException } from "@nestjs/common";
import { ROUTE_ARGS_METADATA } from "@nestjs/common/constants";
import { DelegatedUserId } from "../src";
import { makeContext } from "./helpers";

/** Runs a param decorator's factory the way Nest does. */
function resolve(req: Record<string, unknown>): unknown {
  class Probe {
    handler(@DelegatedUserId() _userId: string): void {}
  }
  const meta = Reflect.getMetadata(
    ROUTE_ARGS_METADATA,
    Probe,
    "handler",
  ) as Record<string, { factory: (data: unknown, ctx: unknown) => unknown }>;
  const { factory } = Object.values(meta)[0]!;
  const { ctx } = makeContext({});
  (ctx.switchToHttp().getRequest() as Record<string, unknown>)["delegation"] =
    req["delegation"];
  return factory(undefined, ctx);
}

describe("DelegatedUserId", () => {
  it("returns the user from the token's sub", () => {
    expect(
      resolve({ delegation: { caller: "nexus-files", userId: "u-1" } }),
    ).toBe("u-1");
  });

  it("refuses a token that names no user", () => {
    expect(() => resolve({ delegation: { caller: "nexus-files" } })).toThrow(
      UnauthorizedException,
    );
  });
});
