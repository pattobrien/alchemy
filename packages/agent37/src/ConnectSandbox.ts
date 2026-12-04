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
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const DevBox = Agent37.Sandbox("DevBox", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const devBox = yield* Agent37.ConnectSandbox(DevBox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const test = yield* devBox.exec("git pull && npm test", { cwd: "/home/node/repo" });
 *         return yield* HttpServerResponse.json(test);
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.ConnectSandboxHttp)),
 * ) {}
 * ```
 *
 * **Example:** An argument vector, environment, stdin and a timeout
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const DevBox = Agent37.Sandbox("DevBox", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const devBox = yield* Agent37.ConnectSandbox(DevBox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const version = yield* devBox.exec(["node", "--version"]);
 *         const greeting = yield* devBox.exec("echo $NAME", { env: { NAME: "Ada" } });
 *         const sorted = yield* devBox.exec("sort", { stdin: "b\na\n" });
 *         const built = yield* devBox.exec("make", { timeout: "2 minutes" });
 *         return yield* HttpServerResponse.json({ version, greeting, sorted, built });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.ConnectSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Running a command in the background
 * **Example:** Follow a build's output
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Stream from "effect/Stream";
 *
 * export const DevBox = Agent37.Sandbox("DevBox", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const devBox = yield* Agent37.ConnectSandbox(DevBox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const build = yield* devBox.start("npm run build", { cwd: "/home/node/repo" });
 *         const decoder = new TextDecoder();
 *         yield* build.output.pipe(
 *           Stream.runForEach(({ fd, data }) => Effect.log(fd, decoder.decode(data))),
 *         );
 *         const exit = yield* build.wait;
 *         return yield* HttpServerResponse.json(exit);
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.ConnectSandboxHttp)),
 * ) {}
 * ```
 *
 * **Example:** Start a server in one request and stop it in another
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const DevBox = Agent37.Sandbox("DevBox", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const devBox = yield* Agent37.ConnectSandbox(DevBox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const url = new URL(request.url, "http://api");
 *         if (url.pathname === "/start") {
 *           const server = yield* devBox.start(["node", "server.js"]);
 *           return yield* HttpServerResponse.json({ processId: server.processId });
 *         }
 *         const processId = Number(url.searchParams.get("processId"));
 *         const server = yield* devBox.processes.attach(processId);
 *         yield* server.kill();
 *         return HttpServerResponse.text("stopped");
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.ConnectSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Reading and writing files
 * **Example:** Write a config file and read a report back
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const DevBox = Agent37.Sandbox("DevBox", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const devBox = yield* Agent37.ConnectSandbox(DevBox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* devBox.files.write("app/config.json", JSON.stringify({ debug: true }));
 *         const report = yield* devBox.files.readText("app/report.txt");
 *         const entries = yield* devBox.files.list("app");
 *         return yield* HttpServerResponse.json({ report, entries });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.ConnectSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Calling a program in the sandbox
 * **Example:** Call port 3000, and proxy everything else to the template's default port
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpClientRequest from "effect/http/HttpClientRequest";
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const DevBox = Agent37.Sandbox("DevBox", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const devBox = yield* Agent37.ConnectSandbox(DevBox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         if (request.url.startsWith("/health")) {
 *           const app = yield* devBox.getTcpPort(3000);
 *           const health = yield* app.fetch(HttpClientRequest.get("/health"));
 *           return HttpServerResponse.text(`app answered ${health.status}`);
 *         }
 *         const port = yield* devBox.getTcpPort();
 *         return yield* port.fetch(request);
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.ConnectSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Pausing it between uses
 * **Example:** Sleep it after the work, or stop and resume it
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const DevBox = Agent37.Sandbox("DevBox", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const devBox = yield* Agent37.ConnectSandbox(DevBox);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         if (request.url.startsWith("/stop")) {
 *           yield* devBox.stop();
 *         } else if (request.url.startsWith("/resume")) {
 *           yield* devBox.resume();
 *         } else {
 *           yield* devBox.exec("npm run nightly");
 *           yield* devBox.sleep();
 *         }
 *         return HttpServerResponse.text("ok");
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.ConnectSandboxHttp)),
 * ) {}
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
