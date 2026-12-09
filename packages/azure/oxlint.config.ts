import { apiDocs, erased } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  { files: ["packages/azure/src/**"], rules: apiDocs.rules },
  {
    files: [
      "packages/azure/src/AzureBindings.ts",
      "packages/azure/src/ContainerApps/JobEventSources.ts",
      "packages/azure/src/Functions/DurableEngine.ts",
      "packages/azure/src/Functions/host/internal.ts",
      "packages/azure/src/Providers.ts",
      "packages/azure/src/StackResourceGroup.ts",
    ],
    rules: erased.rules,
  },
  {
    // The Container Apps schedule loop runs the handler under the app's
    // context, not its init context, so its requirements are cast away
    // where it starts (see the comment in the file).
    files: ["packages/azure/src/ContainerApps/AppEventSources.ts"],
    rules: { "effecttsgo/unsafe-effect-type-assertion": "off" },
  },
];

export default config;
