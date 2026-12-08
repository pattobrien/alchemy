import { fileURLToPath } from "node:url";
import { libraryBuild, libraryPack } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

const source = (directory: string) => fileURLToPath(new URL(directory, import.meta.url));

const tables = ["test/Misuse.", "test/Conformance.", "test/Dual."];
const parts = ".vitest/coverage-parts";
const part = (name: string) =>
  `vp test --coverage --coverage.reportsDirectory=coverage/${name} --reporter=default --reporter=blob --outputFile.blob=${parts}/${name}.json`;
const env = ["KEEP_GENERATED", "CONFORMANCE_DUMP"];
const misuseEnv = ["MISUSE", "MISUSE_MODULES", "MISUSE_PATHS"];
const input = [
  { auto: true },
  "!test/**/*.generated.aggregate.ts",
  "!test/conformance/modules.generated/**",
];

export default defineConfig({
  pack: libraryPack(),
  test: {
    alias: [
      { find: /^@alchemy\.run\/domain(?=\/|$)/, replacement: source("./src") },
      { find: /^alchemy(?=\/|$)/, replacement: source("../alchemy/src") },
    ],
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    coverage: {
      provider: "v8",
      include: [
        "src/Prove/internal/Models/**",
        "src/Prove/internal/Library.ts",
        "src/Prove/internal/Interpreter.ts",
        "src/Prove/internal/Known.ts",
        "src/Prove/internal/Timeline.ts",
        "src/Prove/internal/Value.ts",
      ],
      reporter: ["text-summary"],
    },
  },
  run: {
    tasks: {
      build: libraryBuild(),
      test: {
        command: "vp test",
        cache: { env: [...env, ...misuseEnv, "PAGE_ONLY"], input },
      },
      "test:tables": {
        command: `${part("tables")} ${tables.join(" ")}`,
        cache: {
          env: [...env, ...misuseEnv],
          input,
          output: [{ auto: true }, `${parts}/tables.json`],
        },
      },
      "test:rest": {
        command: `${part("rest")} ${tables.map((table) => `--exclude=${table}*.test.ts`).join(" ")}`,
        cache: {
          env: [...env, "PAGE_ONLY"],
          input,
          output: [{ auto: true }, `${parts}/rest.json`],
        },
      },
      // Every function and every branch: a branch the code cannot take says why with a v8 ignore hint.
      "test:coverage": {
        command: `vp test --merge-reports=${parts} --coverage --coverage.thresholds.functions=100 --coverage.thresholds.branches=100`,
        dependsOn: ["test:tables", "test:rest"],
      },
    },
  },
});
