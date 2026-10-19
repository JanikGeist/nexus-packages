import type { Config } from "jest";
import base from "./jest.config";

// Needs Docker: real MySQL and RabbitMQ through the package's own global setup.
const config: Config = {
  ...base,
  testRegex: "test/.*\\.int-spec\\.ts$",
  globalSetup: "./src/global-setup.ts",
  globalTeardown: "./src/global-teardown.ts",
  testTimeout: 60_000,
};

export default config;
