import { fileURLToPath } from "node:url";
import { libraryBuild, libraryPack } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

const source = (directory: string) => fileURLToPath(new URL(directory, import.meta.url));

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
      // Every function and every branch: a branch the code cannot take says why with a v8 ignore hint.
      // CI runs the tests in parts and holds the gate where it merges their coverage.
      thresholds: process.env.PROVER_PART ? undefined : { functions: 100, branches: 100 },
    },
  },
  run: {
    tasks: {
      build: libraryBuild(),
      test: {
        command: "vp test",
        cache: {
          env: [
            "MISUSE",
            "MISUSE_MODULES",
            "MISUSE_PATHS",
            "PROVER_PART",
            "PAGE_ONLY",
            "KEEP_GENERATED",
            "CONFORMANCE_DUMP",
          ],
        },
      },
    },
  },
});
