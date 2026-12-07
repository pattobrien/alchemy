import { defineConfig } from "vite-plus";
import lint from "./oxlint.config.ts";

const buildPackages = 'vp run --filter "{packages/*}..." build';
const cache = { untrackedEnv: ["GITHUB_ACTIONS", "RAYON_NUM_THREADS"] };

export default defineConfig({
  staged: {
    "*": [
      "vp check --fix",
      "vp lint -c vite.lint-plugins.config.ts --fix --no-error-on-unmatched-pattern",
    ],
  },
  fmt: {
    semi: true,
    singleQuote: false,
    tabWidth: 2,
    useTabs: false,
    printWidth: 100,
    endOfLine: "lf",
    trailingComma: "all",
    ternaries: true,
    sortPackageJson: true,
    insertFinalNewline: true,
    embeddedLanguageFormatting: "auto",
    sortImports: {
      newlinesBetween: false,
    },
    ignorePatterns: [
      "dist/**",
      "submodules/**",
      "*.min.js",
      "**/lib/**",
      "**/mdx/**",
      "**/*.mdx",
      "**/*.md",
      "**/__snapshots__/**",
      "**/.svelte-kit/**",
      "**/routeTree.gen.ts",
      "**/test-results/**",
      "examples/prisma-tanstack-start/src/prisma/contract.d.ts",
      "examples/prisma-tanstack-start/src/prisma/contract.json",
      "**/fixtures/chart/templates/**",
      // Written by the BuildKit oracle; regenerated, never edited.
      "packages/integration-tests/test/Docker/dockerfile-conformance/cases/**",
      "packages/integration-tests/test/Docker/dockerfile-conformance/cases.json",
      "packages/integration-tests/test/Docker/dockerfile-conformance/words/**",
    ],
  },
  lint,
  run: {
    cache: { scripts: false, tasks: true },
    tasks: {
      check: {
        command: [
          "vp fmt --check",
          buildPackages,
          "vp lint --type-aware --type-check --report-unused-disable-directives-severity=error",
          "vp lint -c vite.lint-plugins.config.ts",
        ],
        cache,
      },
      lint: {
        command: [
          "vp fmt --check",
          buildPackages,
          "vp lint --type-aware --report-unused-disable-directives-severity=error",
          "vp lint -c vite.lint-plugins.config.ts",
        ],
        cache,
      },
      typecheck: {
        command: [buildPackages, "vp lint --type-check-only"],
        cache,
      },
    },
  },
});
