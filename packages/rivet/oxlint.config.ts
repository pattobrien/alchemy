import { erased } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  {
    files: ["packages/rivet/src/**"],
    rules: erased.rules,
  },
];

export default config;
