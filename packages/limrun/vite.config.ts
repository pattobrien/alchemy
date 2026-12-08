import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      audit: { command: "node scripts/audit-limrun.ts", cache: false },
    },
  },
});
