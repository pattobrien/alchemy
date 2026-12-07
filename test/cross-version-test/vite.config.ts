import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      "cross-version": { command: "bun run run.ts", cache: false },
    },
  },
});
