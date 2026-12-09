import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      "generate:brand-assets": { command: "bun scripts/generate-brand-assets.ts", cache: false },
      "generate:api-reference": {
        command: "node scripts/generate-api-reference.ts",
        cache: {
          input: [
            "scripts/generate-api-reference.ts",
            "plugins/reference-files.ts",
            { pattern: "packages/*/src/**/*.{ts,tsx}", base: "workspace" },
            { pattern: "scripts/**/*.ts", base: "workspace" },
            { pattern: "pnpm-lock.yaml", base: "workspace" },
          ],
          output: ["src/generated/**"],
        },
      },
      build: {
        command: "astro build",
        dependsOn: ["generate:brand-assets", "generate:api-reference"],
        cache: {
          env: ["DOCS_FAST", "PREVIEW_PACKAGES", "PUBLIC_*"],
          input: [
            "src/**",
            "plugins/**",
            "public/**",
            "astro.config.ts",
            "ec.config.mjs",
            "package.json",
            "tsconfig.json",
            { pattern: "packages/alchemy/package.json", base: "workspace" },
            { pattern: "scripts/**/*.ts", base: "workspace" },
            { pattern: "pnpm-lock.yaml", base: "workspace" },
          ],
          output: ["dist/**"],
        },
      },
      "build:preview": {
        command: "node scripts/stamp-preview-tag.ts",
        dependsOn: ["build"],
        cache: false,
      },
      dev: { command: "alchemy dev", cache: false },
      "dev:site": { command: "astro dev", cache: false },
      preview: { command: "astro preview", cache: false },
      "infra:plan": { command: "bun alchemy plan", cache: false },
      "infra:deploy": { command: "bun alchemy deploy", cache: false },
      "infra:deploy:prod": {
        command: "bun alchemy deploy --stage prod --profile prod",
        cache: false,
      },
      "infra:destroy": { command: "bun alchemy destroy", cache: false },
      "infra:destroy:prod": {
        command: "bun alchemy destroy --stage prod --profile prod",
        cache: false,
      },
    },
  },
});
