import { apiDocs, kindTags, erased } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  { files: ["packages/alchemy/src/**"], rules: apiDocs.rules },
  { files: ["packages/alchemy/test/**"], rules: kindTags.rules },
  {
    files: [
      "packages/alchemy/src/Apply.ts",
      "packages/alchemy/src/Local/RpcSerialization.ts",
      "packages/alchemy/src/Local/RpcServer.ts",
      "packages/alchemy/src/Output.ts",
      "packages/alchemy/src/Provider.ts",
      "packages/alchemy/src/Rpc.ts",
      "packages/alchemy/src/Runtime/Bootstrap.ts",
      "packages/alchemy/src/Runtime/Process.ts",
      "packages/alchemy/src/Telemetry.ts",
      "packages/alchemy/src/TelemetryRuntime.ts",
      "packages/alchemy/src/Util/ConfigProvider.ts",
      "packages/alchemy/src/Workers/DurableObject.ts",
      "packages/alchemy/src/Workers/DurableObjectBridge.ts",
      "packages/alchemy/src/Workers/DurableObjectEngine.ts",
      "packages/alchemy/src/Workers/WorkerBridge.ts",
      "packages/alchemy/src/Workers/Workerd/**",
      // An object's stub: what a call fails with in transit is the platform's.
      "packages/alchemy/src/Workers/ObjectHost.ts",
    ],
    rules: erased.rules,
  },
];

export default config;
