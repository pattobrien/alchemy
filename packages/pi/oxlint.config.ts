import { erased, experimental } from "@alchemy.run/lints/configs";
import type { OxlintOverride } from "vite-plus/lint";

const config: OxlintOverride[] = [
  {
    files: [
      // Agent harnesses hold tools, models and platform sandbox handles
      // whose error and requirement types are erased by the registry
      // (`AI.Sandboxes` takes any platform's handle).
      "packages/pi/src/**",
    ],
    rules: erased.rules,
  },
  {
    // MCP servers are reached through Effect AI's `McpClient`, which Effect
    // still marks experimental. There is no stable client to use instead.
    files: ["packages/pi/src/Harness.ts", "packages/pi/src/internal/mcp.ts"],
    rules: experimental.rules,
  },
];

export default config;
