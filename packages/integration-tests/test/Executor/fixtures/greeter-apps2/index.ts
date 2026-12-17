import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { greeting } from "./greeting.ts";

const Greet = Tool.make("greet", {
  description: "Greets the caller.",
  success: Schema.Struct({ message: Schema.String }),
});

const GreeterTools = Toolkit.make(Greet);

const GreeterLive = GreeterTools.toLayer({
  greet: () => Effect.succeed({ message: greeting("alchemy") }),
});

export const app = McpServer.toolkit(GreeterTools).pipe(
  Layer.provide(GreeterLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "greeter-apps2",
      version: "1.0.0",
      instructions: "Greets the caller.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
