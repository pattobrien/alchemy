import { tooling } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [{ files: ["scripts/**"], rules: tooling.rules }];

export default config;
