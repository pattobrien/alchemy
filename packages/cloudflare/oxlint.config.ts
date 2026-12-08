import { apiDocs, erased } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  { files: ["packages/cloudflare/src/**"], rules: apiDocs.rules },
  {
    files: [
      "packages/cloudflare/src/Containers/ContainerPlatform.ts",
      "packages/cloudflare/src/LocalGateway.ts",
      "packages/cloudflare/src/Workers/Rpc.ts",
      "packages/cloudflare/src/Workers/RpcDurableObject.ts",
      "packages/cloudflare/src/Workflows/WorkflowBridge.ts",
    ],
    rules: erased.rules,
  },
];

export default config;
