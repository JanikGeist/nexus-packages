import type { StartedTestContainer } from "testcontainers";
import { CONTAINERS } from "./global-setup";

/** Jest `globalTeardown`: stops the containers of the global setup. */
export default async function globalTeardown(): Promise<void> {
  const holder = globalThis as typeof globalThis & {
    [CONTAINERS]?: StartedTestContainer[];
  };
  const containers = holder[CONTAINERS] ?? [];
  delete holder[CONTAINERS];
  await Promise.all(containers.map((c) => c.stop()));
}
