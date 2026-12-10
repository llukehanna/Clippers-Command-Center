import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vendored / non-app directories:
    ".*/**",
    "*-[0-9]*.[0-9]*.[0-9]*/**",
    "ui-prototype/**",
    "full logo packs/**",
    "design-system/**",
    "workers/**",
    ".open-next/**",
    ".wrangler/**",
  ]),
]);

export default eslintConfig;
