import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      "validate:publish-packages": { command: "node validate-publish-packages.ts" },
    },
  },
});
