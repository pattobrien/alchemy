import { tooling } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [{ files: ["benchmark/container/**"], rules: tooling.rules }];

export default config;
