import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    plugins: [],
    categories: { correctness: "off" },
    ignorePatterns: ["submodules/**", "demos/**"],
  },
});
