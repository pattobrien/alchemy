import { apiDocs, erased } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  { files: ["packages/gcp/src/**"], rules: apiDocs.rules },
  {
    files: ["packages/gcp/src/GCPBindings.ts", "packages/gcp/src/HostContext.ts"],
    rules: erased.rules,
  },
];

export default config;
