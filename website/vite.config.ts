import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      build: {
        command: "astro build",
        cache: {
          env: ["DOCS_FAST", "PREVIEW_PACKAGE_TAG", "PUBLIC_*"],
          input: [
            "src/**",
            "!src/generated/**",
            "plugins/**",
            "public/**",
            "astro.config.ts",
            "ec.config.mjs",
            "package.json",
            "tsconfig.json",
            { pattern: "packages/*/src/**/*.{ts,tsx}", base: "workspace" },
            { pattern: "packages/alchemy/package.json", base: "workspace" },
            { pattern: "scripts/**/*.ts", base: "workspace" },
            { pattern: "pnpm-lock.yaml", base: "workspace" },
          ],
          output: ["dist/**", "src/generated/**"],
        },
      },
      dev: { command: "astro dev", cache: false },
      preview: { command: "astro preview", cache: false },
      "infra:plan": { command: "alchemy plan", cache: false },
      "infra:deploy": { command: "alchemy deploy", cache: false },
      "infra:destroy": { command: "alchemy destroy", cache: false },
    },
  },
});
