import * as Agent37 from "@alchemy.run/agent37";

export const asyncSandbox = (revision: string) =>
  Agent37.Sandbox("AsyncSandbox", {
    main: new URL("./async-sandbox-server.ts", import.meta.url).pathname,
    env: { GREETING: "hello-from-async" },
    build: {
      input: { transform: { define: { __PROGRAM_REVISION__: JSON.stringify(revision) } } },
    },
  });

export type AsyncSandboxEnv = Agent37.InferEnv<ReturnType<typeof asyncSandbox>>;
