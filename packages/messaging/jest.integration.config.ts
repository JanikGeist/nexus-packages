import type { Config } from "jest";
import base from "./jest.config";

// Needs Docker: a real RabbitMQ through nexus-testing's global setup (from
// source, so the workspace needs no build first).
const config: Config = {
  ...base,
  testRegex: "test/.*\\.int-spec\\.ts$",
  globalSetup: "../testing/src/global-setup.ts",
  globalTeardown: "../testing/src/global-teardown.ts",
  testTimeout: 60_000,
};

export default config;
