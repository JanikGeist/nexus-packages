// The one ESLint configuration of the NexusOfConstructs TypeScript repos
// (Engineering Guidelines 4.1). Repos extend it and add no rules of their own;
// a rule change is a release of this package plus a version bump in each repo.
import prettierRecommended from "eslint-plugin-prettier/recommended";
import globals from "globals";
import tseslint from "typescript-eslint";

/** Rules every TypeScript repo shares, the Nuxt frontend included. */
export const sharedRules = {
  "@typescript-eslint/no-explicit-any": "error",
  "@typescript-eslint/no-unused-vars": [
    "error",
    {
      argsIgnorePattern: "^_",
      varsIgnorePattern: "^_",
      caughtErrorsIgnorePattern: "^_",
    },
  ],
};

/**
 * Prettier as a lint rule, so `lint` also checks formatting. Prettier runs
 * with its defaults (see ./prettier.json); its stylistic overlap with ESLint
 * is switched off.
 */
export const prettier = prettierRecommended;

/**
 * Flat config for a NestJS service or a library: typescript-eslint's
 * recommended set, type-aware where it matters (floating promises), Node and
 * Jest globals, and Prettier.
 *
 * ```js
 * // eslint.config.mjs
 * import { nestjs } from "@nexusofconstructs/config/eslint";
 * export default nestjs({ tsconfigRootDir: import.meta.dirname });
 * ```
 *
 * @param {{ tsconfigRootDir: string }} options
 */
export function nestjs({ tsconfigRootDir }) {
  return tseslint.config(
    { ignores: ["dist/", "coverage/", "node_modules/", "**/*.mjs"] },
    tseslint.configs.recommended,
    prettier,
    {
      languageOptions: {
        globals: { ...globals.node, ...globals.jest },
        parserOptions: { projectService: true, tsconfigRootDir },
      },
      rules: {
        ...sharedRules,
        // A promise nobody awaits fails silently; fire-and-forget must say so
        // with `void` and its own catch.
        "@typescript-eslint/no-floating-promises": "error",
        // `import x = require("x")` is TypeScript's own CommonJS interop form
        // (used for supertest in the e2e tests); plain require() stays banned.
        "@typescript-eslint/no-require-imports": [
          "error",
          { allowAsImport: true },
        ],
      },
    },
  );
}
