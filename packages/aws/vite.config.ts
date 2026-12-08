import { libraryBuild, libraryPack, libraryTypecheck } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack({ sourceOnly: ["./Bootstrap/*"] }),
  run: {
    tasks: {
      build: libraryBuild(),
      typecheck: libraryTypecheck(),
      generate: {
        command: "node scripts/generate-iam-actions.ts",
        cache: {
          input: [
            { pattern: "submodules/distilled/packages/aws/src/services/**", base: "workspace" },
            "scripts/generate-iam-actions.ts",
          ],
          output: ["src/IAM/actions.generated.ts"],
        },
      },
      "audit:service": { command: "node scripts/audit-service.ts", cache: false },
    },
  },
});
