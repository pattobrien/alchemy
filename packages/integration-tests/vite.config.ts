import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      test: {
        command: "alchemy-test",
        cache: false,
        dependsOn: [
          "@alchemy.run/cloudflare-runtime#build",
          "@alchemy.run/frontend-frameworks#build",
        ],
      },
    },
  },
});
