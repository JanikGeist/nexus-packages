// Runs the audit gate from .github/workflows/frontend.yml against made-up
// `npm audit --json` reports and allowlists, and checks which ones block.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const workflow = readFileSync(".github/workflows/frontend.yml", "utf8");
const gate = workflow
  .split("audit-gate.mjs\" <<'EOF'\n")[1]
  .split("\n          EOF\n")[0]
  .split("\n")
  .map((line) => line.slice(10))
  .join("\n");

const dir = mkdtempSync(join(tmpdir(), "audit-gate-test-"));
writeFileSync(join(dir, "gate.mjs"), gate);

const advisory = (id, severity, name) => ({
  source: 1,
  name,
  severity,
  title: `${name} is broken`,
  url: `https://github.com/advisories/${id}`,
  range: "<=1.0.0",
});
const report = (...advisories) => ({
  vulnerabilities: Object.fromEntries(
    advisories.map((a) => [a.name, { via: [a, "some-parent"] }]),
  ),
});
const braces = advisory("GHSA-vfj7-8cjw-p6xm", "high", "braces");
const forge = advisory("GHSA-86w9-cpqp-85rv", "critical", "node-forge");
const unhead = advisory("GHSA-95h2-gj7x-gx9w", "moderate", "unhead");
const accept = (id, until = "2999-01-01", reason = "dev tooling only") => ({
  id,
  reason,
  until,
});

let n = 0;
function gateRun(audit, allowlist) {
  const name = `case-${n++}`;
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(audit));
  if (allowlist) {
    writeFileSync(
      join(dir, `${name}.allow.json`),
      JSON.stringify({ advisories: allowlist }),
    );
  }
  return spawnSync(
    "node",
    [
      join(dir, "gate.mjs"),
      join(dir, `${name}.json`),
      join(dir, `${name}.allow.json`),
    ],
    { encoding: "utf8" },
  );
}

const failures = [];
function expect(label, result, status, outputPattern) {
  const ok =
    result.status === status &&
    (!outputPattern || outputPattern.test(result.stdout));
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok)
    failures.push(
      `${label}: status ${result.status}\n${result.stdout}${result.stderr}`,
    );
}

expect("clean report passes", gateRun(report()), 0);
expect("moderate advisories don't block", gateRun(report(unhead)), 0);
expect(
  "high advisory without allowlist blocks",
  gateRun(report(braces)),
  1,
  /::error::high GHSA-vfj7-8cjw-p6xm in braces/,
);
expect(
  "accepted advisories pass",
  gateRun(report(braces, forge), [
    accept("GHSA-vfj7-8cjw-p6xm"),
    accept("GHSA-86w9-cpqp-85rv"),
  ]),
  0,
  /Accepted until 2999-01-01: high GHSA-vfj7-8cjw-p6xm/,
);
expect(
  "an unaccepted advisory next to an accepted one blocks",
  gateRun(report(braces, forge), [accept("GHSA-vfj7-8cjw-p6xm")]),
  1,
  /::error::critical GHSA-86w9-cpqp-85rv/,
);
expect(
  "an expired acceptance blocks",
  gateRun(report(braces), [accept("GHSA-vfj7-8cjw-p6xm", "2020-01-01")]),
  1,
  /accepted until 2020-01-01; review it/,
);
expect(
  "an entry without a reason is rejected",
  gateRun(report(braces), [accept("GHSA-vfj7-8cjw-p6xm", "2999-01-01", " ")]),
  1,
  /every entry needs a GHSA id, a reason and an until date/,
);
expect(
  "a stale entry only warns",
  gateRun(report(), [accept("GHSA-vfj7-8cjw-p6xm")]),
  0,
  /::warning::.*GHSA-vfj7-8cjw-p6xm no longer applies/,
);
expect(
  "a failed npm audit is not a pass",
  gateRun({ error: { code: "E401", summary: "Unauthorized" } }),
  2,
  /::error::npm audit failed: Unauthorized/,
);

if (failures.length > 0) {
  console.error(`\n${failures.join("\n\n")}`);
  process.exit(1);
}
