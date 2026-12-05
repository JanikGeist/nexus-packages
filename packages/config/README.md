# @nexusofconstructs/config

The one lint, format and TypeScript configuration of the NexusOfConstructs
TypeScript repos (Engineering Guidelines 4.1). Repos extend it and keep no rules
or options of their own; a rule change is a release of this package plus an
exact version bump in each repo.

| Export                                         | What                                                                                                                                    |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `@nexusofconstructs/config/eslint`             | ESLint 9 flat config: `nestjs({ tsconfigRootDir })` for services and libraries, plus `sharedRules` and `prettier` for the Nuxt frontend |
| `@nexusofconstructs/config/prettier`           | Prettier defaults (double quotes, trailing commas, width 80)                                                                            |
| `@nexusofconstructs/config/tsconfig.base.json` | Strict base tsconfig for the NestJS services                                                                                            |

## NestJS service

```bash
npm install --save-dev --save-exact @nexusofconstructs/config@0.1.0
npm install --save-dev eslint@^9 prettier@^3
```

```js
// eslint.config.mjs
import { nestjs } from "@nexusofconstructs/config/eslint";

export default nestjs({ tsconfigRootDir: import.meta.dirname });
```

```jsonc
// package.json
"prettier": "@nexusofconstructs/config/prettier"
```

```jsonc
// tsconfig.json: only paths and repo-specific additions stay here
{
  "extends": "@nexusofconstructs/config/tsconfig.base.json",
  "compilerOptions": { "outDir": "./dist", "baseUrl": "./" },
}
```

`nestjs()` is typescript-eslint's recommended set with type information, Node and
Jest globals, Prettier as a lint rule (so `lint:check` also checks formatting),
and these on top:

| Rule                                                 | Why                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `no-explicit-any: error`                             | `unknown` and narrowing instead                                                      |
| `no-floating-promises: error`                        | A promise nobody awaits fails silently; fire-and-forget is `void` plus its own catch |
| `no-unused-vars` with `^_` ignored                   | `_` marks a deliberately unused argument                                             |
| `no-require-imports` allowing `import x = require()` | TypeScript's own CommonJS interop form (supertest in e2e tests)                      |

## Nuxt frontend

```js
// eslint.config.mjs
import { prettier, sharedRules } from "@nexusofconstructs/config/eslint";
import withNuxt from "./.nuxt/eslint.config.mjs";

export default withNuxt({ rules: sharedRules }).append(prettier);
```

## One-time reformat

Format-only commits are listed in `.git-blame-ignore-revs`, so `git blame` skips
them (`git config blame.ignoreRevsFile .git-blame-ignore-revs`; GitHub reads the
file on its own).

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE). Part of
[Nexus of Constructs](https://nexusofconstructs.de)
([source](https://github.com/JanikGeist/nexus-packages)); provided as is,
without support.
