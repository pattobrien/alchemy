import { erased } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  {
    files: ["packages/effect-cluster/src/**"],
    rules: erased.rules,
  },
];

export default config;
