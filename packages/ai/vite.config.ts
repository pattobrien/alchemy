import { libraryBuild, libraryPack, libraryTypecheck } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack({ worker: true }),
  run: {
    tasks: {
      build: libraryBuild(),
      typecheck: libraryTypecheck(),
      generate: {
        command: "bun scripts/generate-codemode.ts",
        cache: {
          input: ["scripts/generate-codemode.ts", "package.json"],
          output: ["src/internal/codemode-*.generated.ts"],
        },
      },
    },
  },
});
