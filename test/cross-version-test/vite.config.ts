import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      "test:live": { command: "bun run run.ts", cache: false },
    },
  },
});
