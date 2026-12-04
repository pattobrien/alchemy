import { defineConfig } from "vite-plus";
import { libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ worker: true }),
  run: {
    tasks: {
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
