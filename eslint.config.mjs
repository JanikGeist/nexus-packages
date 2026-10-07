// This repo publishes the preset, so it uses it from source rather than from the registry.
import { nestjs } from "./packages/config/src/eslint.mjs";

export default nestjs({ tsconfigRootDir: import.meta.dirname });
