import * as Agent37 from "@alchemy.run/agent37";

export const Greeter = Agent37.Sandbox("Greeter", {
  main: "./src/server.ts",
  public: true,
  env: { GREETING: "hello" },
});

export type GreeterEnv = Agent37.InferEnv<typeof Greeter>;
