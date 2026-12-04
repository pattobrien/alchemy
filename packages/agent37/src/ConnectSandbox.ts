import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Sandbox } from "./Sandbox.ts";
import type { ConnectedSandbox } from "./SandboxClient.ts";

/**
 * Work with one {@link Sandbox} declared in the stack, from a Worker,
 * Function or any other host: run and start commands, read and write files,
 * call its ports, stop, resume, sleep or snapshot it, and read its logs,
 * metrics and backups. The handle has the same operations as the sandboxes
 * `CreateSandbox` returns, except `fork` and `delete`; its `sandboxId` is an
 * Effect, read at runtime.
 *
 * Agent37 mints keys only in its dashboard, every key reaches the whole
 * workspace, and the platform signs no workload identity, so no key can be
 * scoped to this sandbox. The host gets the workspace key the stack deploys
 * with, as a secret in its environment: code on the host can reach every
 * sandbox in the workspace.
 *
 * ### Running commands
 * **Example:** Pull and test on request
 * ```typescript
 * const devBox = yield* Agent37.ConnectSandbox(DevBox);
 * return {
 *   fetch: Effect.gen(function* () {
 *     const test = yield* devBox.exec("git pull && npm test", { cwd: "/home/node/repo" });
 *     return yield* HttpServerResponse.json(test);
 *   }),
 * };
 * ```
 *
 * **Example:** An argument vector, environment, stdin and a timeout
 * ```typescript
 * const version = yield* devBox.exec(["node", "--version"]);
 * const greeting = yield* devBox.exec("echo $NAME", { env: { NAME: "Ada" } });
 * const sorted = yield* devBox.exec("sort", { stdin: "b\na\n" });
 * const slow = yield* devBox.exec("make", { timeout: "2 minutes" }); // Agent37.ExecTimedOut
 * ```
 *
 * ### Running a command in the background
 * **Example:** Follow a build's output
 * ```typescript
 * const build = yield* devBox.start("npm run build", { cwd: "/home/node/repo" });
 * yield* build.output.pipe(
 *   Stream.runForEach(({ fd, data }) => Effect.log(fd, new TextDecoder().decode(data))),
 * );
 * const { exitCode } = yield* build.wait;
 * ```
 *
 * **Example:** Start a server, and stop it from a later request
 * ```typescript
 * const server = yield* devBox.start(["node", "server.js"]);
 * // later, with the id from server.processId
 * const attached = yield* devBox.processes.attach(processId);
 * yield* attached.kill();
 * ```
 *
 * ### Reading and writing files
 * **Example:** Write a config file and read a report back
 * ```typescript
 * yield* devBox.files.write("app/config.json", JSON.stringify({ debug: true }));
 * const report = yield* devBox.files.readText("app/report.txt");
 * const entries = yield* devBox.files.list("app");
 * ```
 *
 * ### Calling a program in the sandbox
 * **Example:** Call port 3000
 * ```typescript
 * const port = yield* devBox.getTcpPort(3000);
 * const response = yield* port.fetch(HttpClientRequest.get("/health"));
 * ```
 *
 * **Example:** Proxy the Worker's request to the template's default port
 * ```typescript
 * const port = yield* devBox.getTcpPort();
 * return yield* port.fetch(yield* HttpServerRequest);
 * ```
 *
 * ### Pausing it between uses
 * **Example:** Sleep when the work is done
 * ```typescript
 * yield* devBox.sleep(); // the next exec or request wakes it
 * ```
 *
 * **Example:** Stop it and resume it
 * ```typescript
 * yield* devBox.stop();
 * yield* devBox.resume();
 * ```
 *
 * @binding
 * @product Sandbox
 */
export interface ConnectSandbox extends Binding.Service<
  ConnectSandbox,
  "Agent37.ConnectSandbox",
  (sandbox: Sandbox) => Effect.Effect<ConnectedSandbox>
> {}

export const ConnectSandbox = Binding.Service<ConnectSandbox>("Agent37.ConnectSandbox");
