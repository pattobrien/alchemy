import * as Agent37 from "@alchemy.run/agent37";

export const asyncSandbox = (
  revision: string,
  options: { readonly public?: boolean; readonly port?: number } = {},
) =>
  Agent37.Sandbox("AsyncSandbox", {
    main: new URL("./async-sandbox-server.ts", import.meta.url).pathname,
    env: { GREETING: "hello-from-async" },
    build: {
      input: { transform: { define: { __PROGRAM_REVISION__: JSON.stringify(revision) } } },
    },
    ...options,
  });

export type AsyncSandboxEnv = Agent37.InferEnv<ReturnType<typeof asyncSandbox>>;
