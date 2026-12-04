import { apiDocs, kindTags } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  { files: ["packages/better-auth/src/**"], rules: apiDocs.rules },
  { files: ["packages/better-auth/test/**"], rules: kindTags.rules },
];

export default config;
