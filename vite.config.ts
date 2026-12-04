import { defineConfig } from "vite-plus";
import fmt from "./oxfmt.config.ts";
import lint from "./oxlint.config.ts";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt,
  lint,
  run: {
    cache: true,
    tasks: {
      check: {
        command: "vp check --continue-on-error",
        cache: { untrackedEnv: ["GITHUB_ACTIONS"] },
      },
    },
  },
});
