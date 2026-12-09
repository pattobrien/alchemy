import { kindTags } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  { files: ["packages/integration-tests/test/**"], rules: kindTags.rules },
];

export default config;
