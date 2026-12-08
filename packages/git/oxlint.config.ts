import { apiDocs, erased } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  { files: ["packages/git/src/**"], rules: apiDocs.rules },
  {
    files: ["packages/git/src/BlobStoreS3.ts"],
    rules: erased.rules,
  },
];

export default config;
