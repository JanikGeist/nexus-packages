import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ENV, MYSQL_UTILITY_DATABASE, requireEnv, uniqueName } from "./infra";

const run = promisify(execFile);

export interface PrismaPaths {
  /** Defaults to `prisma/schema.prisma`, relative to the working directory. */
  schema?: string;
  /** Defaults to `prisma/migrations`. */
  migrations?: string;
}

/**
 * The service's own Prisma CLI, so the test migrates with the version it
 * deploys with.
 */
function prismaCli(): string {
  try {
    return require.resolve("prisma/build/index.js", {
      paths: [process.cwd()],
    });
  } catch {
    throw new Error(
      "prisma is not installed in this service (devDependency `prisma`)",
    );
  }
}

async function prisma(args: string[], databaseUrl: string): Promise<string> {
  const { stdout } = await run(process.execPath, [prismaCli(), ...args], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

function databaseUrl(name: string): string {
  return `${requireEnv(ENV.mysql)}/${name}`;
}

/** `migrate diff` needs its shadow database to exist already. */
async function createEmptyDatabase(name: string): Promise<string> {
  const pending = run(process.execPath, [
    prismaCli(),
    "db",
    "execute",
    "--url",
    databaseUrl(MYSQL_UTILITY_DATABASE),
    "--stdin",
  ]);
  pending.child.stdin?.end(`CREATE DATABASE \`${name}\`;`);
  await pending;
  return databaseUrl(name);
}

/**
 * Creates a fresh database, applies every migration with `prisma migrate
 * deploy` (exactly what a release runs) and returns its URL. Set it as
 * `DATABASE_URL` before the testing module is compiled.
 */
export async function createTestDatabase(
  paths: PrismaPaths = {},
): Promise<string> {
  const url = databaseUrl(uniqueName("it"));
  // migrate deploy creates the database when it doesn't exist.
  await prisma(
    ["migrate", "deploy", "--schema", paths.schema ?? "prisma/schema.prisma"],
    url,
  );
  return url;
}

/**
 * What `schema.prisma` has that the migrations don't produce (or the other
 * way round), as Prisma's human-readable summary; `""` when they match. A
 * model change without a migration makes this non-empty.
 */
export async function migrationDrift(paths: PrismaPaths = {}): Promise<string> {
  const schema = paths.schema ?? "prisma/schema.prisma";
  const migrations = paths.migrations ?? "prisma/migrations";
  const shadow = await createEmptyDatabase(uniqueName("shadow"));
  try {
    await run(
      process.execPath,
      [
        prismaCli(),
        "migrate",
        "diff",
        "--from-migrations",
        migrations,
        "--to-schema-datamodel",
        schema,
        "--shadow-database-url",
        shadow,
        "--exit-code",
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    return "";
  } catch (error) {
    // --exit-code: 2 means the diff is not empty, anything else failed.
    const failure = error as {
      code?: number;
      stdout?: string;
      stderr?: string;
    };
    if (failure.code === 2) {
      return (failure.stdout ?? "").trim();
    }
    throw error;
  }
}
