import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      e2e: { command: "bun run src/e2e/Cli.ts", cache: false },
    },
  },
});
