import { apiDocs, erased, experimental } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  { files: ["packages/domain/src/**"], rules: apiDocs.rules },
  {
    files: ["packages/domain/src/**"],
    rules: erased.rules,
  },
  {
    // Effect UI marks its whole API experimental; the adapter has no stable API to use instead.
    files: ["packages/domain/src/EffectUI.ts"],
    rules: experimental.rules,
  },
];

export default config;
