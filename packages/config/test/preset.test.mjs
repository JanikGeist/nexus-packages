import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { nestjs, sharedRules } from "../src/eslint.mjs";

const rulesOf = (config) =>
  Object.assign({}, ...config.map((block) => block.rules ?? {}));

test("forbids explicit any and floating promises", () => {
  const rules = rulesOf(nestjs({ tsconfigRootDir: "/tmp" }));
  assert.equal(rules["@typescript-eslint/no-explicit-any"], "error");
  assert.equal(rules["@typescript-eslint/no-floating-promises"], "error");
});

test("runs Prettier as a lint rule", () => {
  const rules = rulesOf(nestjs({ tsconfigRootDir: "/tmp" }));
  assert.equal(rules["prettier/prettier"], "error");
});

test("enables type information for the type-aware rules", () => {
  const config = nestjs({ tsconfigRootDir: "/repo" });
  const options = config.find((b) => b.languageOptions?.parserOptions)
    ?.languageOptions.parserOptions;
  assert.equal(options.projectService, true);
  assert.equal(options.tsconfigRootDir, "/repo");
});

test("shares the unused-vars underscore convention with the frontend", () => {
  assert.deepEqual(sharedRules["@typescript-eslint/no-unused-vars"][1], {
    argsIgnorePattern: "^_",
    varsIgnorePattern: "^_",
    caughtErrorsIgnorePattern: "^_",
  });
});

test("Prettier runs with its defaults", () => {
  const config = JSON.parse(
    readFileSync(new URL("../src/prettier.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(config, {});
});

test("the base tsconfig is strict", () => {
  const { compilerOptions } = JSON.parse(
    readFileSync(new URL("../src/tsconfig.base.json", import.meta.url), "utf8"),
  );
  assert.equal(compilerOptions.strict, true);
  assert.equal(compilerOptions.noUncheckedIndexedAccess, true);
});
