import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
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
