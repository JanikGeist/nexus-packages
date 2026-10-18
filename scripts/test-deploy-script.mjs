// Runs the remote-script generator from .github/workflows/deploy.yml against a
// throwaway git repo with a tag, the way the VPS runs it (`bash -s` on stdin),
// and checks the cases a deploy must get right. The deploy job itself only runs
// on a release, so this is what catches a broken generator before then.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
const step = workflow
  .split("- name: Write the remote script")[1]
  .split("\n      - name: ")[0];
const generator = step
  .split("run: |\n")[1]
  .split("\n")
  .map((line) => line.slice(10))
  .join("\n");

const dir = mkdtempSync(join(tmpdir(), "deploy-test-"));
const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
git("init", "-q", "--bare", "origin.git");
git("clone", "-q", "origin.git", "work");
const work = join(dir, "work");
const inWork = (...args) =>
  execFileSync("git", args, { cwd: work, stdio: "pipe" });
inWork(
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@t",
  "commit",
  "-q",
  "--allow-empty",
  "-m",
  "init",
);
inWork("tag", "v1.2.3");
inWork("push", "-q", "origin", "HEAD", "v1.2.3");
git("clone", "-q", "origin.git", "vps");

function deploy(
  name,
  {
    commands = "",
    health = "",
    registryLogin = "false",
    image = "",
    action = "deploy",
  },
) {
  const env = {
    ...process.env,
    REF: "v1.2.3",
    DEPLOY_PATH: join(dir, "vps"),
    COMMANDS: commands,
    IMAGE: image,
    ACTION: action,
    RELEASE_SCRIPT: join(dir, "release stub.sh"),
    HEALTH_COMMAND: health,
    REGISTRY_LOGIN: registryLogin,
    REGISTRY_USER: "bob",
    REGISTRY_TOKEN: "tok'en$(touch pwned)",
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
  };
  const genDir = mkdtempSync(join(dir, `${name}-`));
  writeFileSync(join(genDir, "gen.sh"), generator);
  execFileSync("bash", ["gen.sh"], { cwd: genDir, env });
  const script = readFileSync(join(genDir, "deploy.sh"));
  // Fed on stdin, exactly like `ssh ... 'bash -s' < deploy.sh`.
  return spawnSync("bash", ["-s"], { input: script, env, encoding: "utf8" });
}

execFileSync("mkdir", ["-p", join(dir, "bin")]);
const dockerLog = join(dir, "docker.log");
writeFileSync(
  join(dir, "bin", "docker"),
  `#!/bin/sh\necho "docker $*" | tee -a ${dockerLog}; cat >/dev/null\n`,
  { mode: 0o755 },
);

// Stands in for nexus-infra's scripts/release.sh: logs its arguments and where it ran.
const releaseLog = join(dir, "release.log");
writeFileSync(
  join(dir, "release stub.sh"),
  `#!/bin/sh\necho "release $* in $(basename "$PWD")" >> ${releaseLog}\n`,
  { mode: 0o755 },
);

const failures = [];
const check = (name, ok, result) => {
  if (!ok)
    failures.push(
      `${name}\n--- stdout\n${result.stdout}\n--- stderr\n${result.stderr}`,
    );
  else console.log(`ok - ${name}`);
};

let r = deploy("stdin", {
  // `cat` reads stdin like `docker compose exec -T` does; nothing after it may be lost.
  commands: 'echo "on $REF"\ncat >/dev/null\necho after-stdin-reader',
  health: "false",
});
check(
  "a command that reads stdin does not swallow the rest of the script",
  r.stdout.includes("on v1.2.3") &&
    r.stdout.includes("after-stdin-reader") &&
    r.status === 1,
  r,
);
check(
  "a failing health check fails the deploy",
  r.status === 1 && r.stdout.includes("Health check FAILED"),
  r,
);

r = deploy("healthy", { commands: "touch healthy", health: "test -f healthy" });
check(
  "a passing health check ends the deploy green",
  r.status === 0 && r.stdout.includes("Healthy"),
  r,
);

r = deploy("failing-command", { commands: "false\necho must-not-run" });
check(
  "a failing command stops the deploy",
  r.status !== 0 && !r.stdout.includes("must-not-run"),
  r,
);

r = deploy("registry", { commands: "echo deployed", registryLogin: "true" });
check(
  "the registry token is quoted, used and logged out again",
  r.status === 0 &&
    readFileSync(dockerLog, "utf8").includes(
      "docker login ghcr.io -u bob --password-stdin",
    ) &&
    readFileSync(dockerLog, "utf8").includes("docker logout ghcr.io") &&
    !execFileSync("ls", [join(dir, "vps")])
      .toString()
      .includes("pwned"),
  r,
);

const digest = `ghcr.io/janikgeist/nexus-todos@sha256:${"a".repeat(64)}`;
r = deploy("image", { image: digest, health: "false" });
check(
  "image mode hands tag and digest to the release script and logs in to the registry",
  r.status === 0 &&
    readFileSync(releaseLog, "utf8").includes(
      `release deploy v1.2.3 ${digest} in vps`,
    ) &&
    readFileSync(dockerLog, "utf8").split("docker login").length === 3,
  r,
);

r = deploy("rollback", { action: "rollback" });
check(
  "rollback runs the release script's rollback, logged in to the registry",
  r.status === 0 &&
    readFileSync(releaseLog, "utf8").includes("release rollback in vps") &&
    readFileSync(dockerLog, "utf8").split("docker login").length === 4,
  r,
);

if (failures.length > 0) {
  console.error(failures.join("\n\n"));
  process.exit(1);
}
