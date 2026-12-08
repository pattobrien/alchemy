import { libraryBuild, libraryPack } from "@alchemy.run/vite-configs/pack";
import { defaultServerConditions, defineConfig } from "vite-plus";

const sourceCondition = "@alchemy.run/domain/source";

export default defineConfig({
  pack: libraryPack({ sourceCondition }),
  ssr: { resolve: { conditions: [sourceCondition, ...defaultServerConditions] } },
  test: {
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
        dependsOn: ["build"],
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
