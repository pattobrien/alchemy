import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    ignorePatterns: ["submodules/**", "examples/**", "demos/**", "**/fixtures/**"],
  },
});
