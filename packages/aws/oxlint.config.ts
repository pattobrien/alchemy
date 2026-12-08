import { apiDocs, erased } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  { files: ["packages/aws/src/**"], rules: apiDocs.rules },
  {
    files: [
      "packages/aws/src/AWSBindings.ts",
      "packages/aws/src/Lambda/MicrovmBinding.ts",
      "packages/aws/src/Lambda/MicrovmProvider.ts",
      "packages/aws/src/Lambda/MicrovmRuntimeContext.ts",
      "packages/aws/src/StepFunctions/Asl/simulate.ts",
    ],
    rules: erased.rules,
  },
];

export default config;
