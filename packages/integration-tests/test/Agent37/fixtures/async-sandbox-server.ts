import { createServer } from "node:http";
import type { AsyncSandboxEnv } from "./async-sandbox.ts";

declare const __PROGRAM_REVISION__: string;

const env = process.env as unknown as AsyncSandboxEnv;

// @ts-expect-error
void env.UNDECLARED_KEY;

createServer((_request, response) => {
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify({ form: "async", greeting: env.GREETING, revision: __PROGRAM_REVISION__ }),
  );
}).listen(Number(process.env.PORT), "0.0.0.0");
