// Fails if any workspace package would publish files other than its build
// output, package.json, README, LICENSE and NOTICE. Guards against leaking
// tests, fixtures or env files into the registry.
import { execFileSync } from "node:child_process";

const ALLOWED = [
  /^dist\//,
  /^package\.json$/,
  /^README\.md$/,
  /^LICENSE$/,
  /^NOTICE$/,
];

const workspaces = JSON.parse(
  execFileSync("npm", ["query", ".workspace"], { encoding: "utf8" }),
);

let failed = false;
for (const { name, location } of workspaces) {
  let ok = true;
  const [result] = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json", "--workspace", location], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }),
  );
  const files = result.files.map((f) => f.path);
  const unexpected = files.filter((p) => !ALLOWED.some((re) => re.test(p)));
  if (!files.some((p) => p.startsWith("dist/"))) {
    console.error(`${name}: no dist/ files in the package — was it built?`);
    ok = false;
  }
  if (unexpected.length > 0) {
    console.error(`${name}: unexpected files in the package:\n  ${unexpected.join("\n  ")}`);
    ok = false;
  }
  if (ok) console.log(`${name}@${result.version}: ${files.length} files OK`);
  else failed = true;
}

process.exit(failed ? 1 : 0);
