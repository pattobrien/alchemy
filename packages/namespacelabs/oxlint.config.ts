import { apiDocs } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  { files: ["packages/namespacelabs/src/**"], rules: apiDocs.rules },
];

export default config;
