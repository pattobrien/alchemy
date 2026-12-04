import { defineConfig } from "vite-plus";
import { libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ sourceOnly: ["./Bootstrap/*"] }),
  run: {
    tasks: {
      generate: {
        command: "node ../../scripts/generate-iam-actions.ts",
        cache: {
          input: [
            { pattern: "submodules/distilled/packages/aws/src/services/**", base: "workspace" },
            { pattern: "scripts/generate-iam-actions.ts", base: "workspace" },
          ],
          output: ["src/IAM/actions.generated.ts"],
        },
      },
    },
  },
});
