// Publishes every workspace package whose current version is not yet in the
// registry. A repo tag therefore releases whichever packages had their version
// bumped, and re-running it is harmless.
import { execFileSync } from "node:child_process";

const workspaces = JSON.parse(
  execFileSync("npm", ["query", ".workspace"], { encoding: "utf8" }),
);

for (const { name, version, location, private: isPrivate } of workspaces) {
  if (isPrivate) continue;
  let published = false;
  try {
    execFileSync("npm", ["view", `${name}@${version}`, "version"], {
      stdio: "pipe",
    });
    published = true;
  } catch (err) {
    const output = `${err.stdout ?? ""}${err.stderr ?? ""}`;
    if (!/E404|404 Not Found|is not in this registry/.test(output)) throw err;
  }
  if (published) {
    console.log(`${name}@${version} already published, skipping`);
    continue;
  }
  console.log(`Publishing ${name}@${version}`);
  execFileSync("npm", ["publish", "--workspace", location], { stdio: "inherit" });
}
