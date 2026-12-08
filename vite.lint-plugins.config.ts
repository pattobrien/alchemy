import { jsPluginOverrides, jsPlugins } from "@alchemy.run/lints/configs";
import { defineConfig } from "vite-plus";
import { internalImports, overrides } from "./oxlint.config.ts";

export default defineConfig({
  lint: {
    plugins: [],
    categories: { correctness: "off" },
    jsPlugins,
    ignorePatterns: ["submodules/**", "demos/**", "**/fixtures/**", "examples/**/*.test.ts"],
    overrides: [
      { files: ["examples/**"], rules: internalImports },
      ...jsPluginOverrides(overrides),
      { files: ["**/*.d.ts"], rules: { "alchemy/api-jsdoc-layout": "off" } },
    ],
  },
});
