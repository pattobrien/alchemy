import { jsPluginOverrides, jsPlugins } from "@alchemy.run/lints/configs";
import { defineConfig } from "vite-plus";
import { overrides } from "./oxlint.config.ts";

export default defineConfig({
  lint: {
    plugins: [],
    categories: { correctness: "off" },
    jsPlugins,
    ignorePatterns: ["submodules/**", "examples/**", "demos/**", "**/fixtures/**"],
    overrides: jsPluginOverrides(overrides),
  },
});
