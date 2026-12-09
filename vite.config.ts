import { defineConfig } from "vite-plus";
import lint from "./oxlint.config.ts";

const lintCommands = [
  "vp fmt --check",
  "vp lint --type-aware --report-unused-disable-directives-severity=error",
  "vp lint -c vite.lint-plugins.config.ts",
];
const typecheckCommands = [
  "tsrs --noEmit",
  'vp run --fail-if-no-match --cache --concurrency-limit 1 --filter "{packages/*}" --filter "{examples/**}" --filter "{benchmark/*}" --filter "{scripts}" --filter "{stacks}" typecheck',
];
const fixtureOutputs = [
  "dist",
  "test-results",
  ".astro",
  ".nuxt",
  ".output",
  ".next",
  ".open-next",
  ".svelte-kit",
  "app/dist",
].flatMap((dir) => [
  `!packages/frontend-frameworks/fixtures/*/${dir}`,
  `!packages/frontend-frameworks/fixtures/*/${dir}/**`,
]);
const cache = {
  untrackedEnv: ["GITHUB_ACTIONS", "RAYON_NUM_THREADS"],
  input: [{ auto: true }, "!packages/*/.alchemy/**", ...fixtureOutputs],
};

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
      "**/pages.gen.ts",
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
      "build:packages": 'vp run --fail-if-no-match --filter "{packages/*}..." build',
      check: {
        command: [...lintCommands, ...typecheckCommands],
        dependsOn: ["build:packages"],
        cache,
      },
      lint: { command: lintCommands, dependsOn: ["build:packages"], cache },
      typecheck: { command: typecheckCommands, dependsOn: ["build:packages"], cache },
    },
  },
});
