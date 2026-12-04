import type * as sandbox from "@distilled.cloud/agent37/sandbox";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Agent37Error, Agent37Sandbox } from "./SandboxClient.ts";
import type { Template } from "./Template.ts";

/**
 * Agent37's `createInstance` parameters, without `template` (the binding's)
 * and with `metadata` merged under the host's ownership keys.
 */
export type CreateSandboxOptions = Omit<sandbox.CreateInstanceRequest, "template" | "metadata"> & {
  /** Your key/value pairs. Keys starting with `alchemy::` are the binding's. */
  readonly metadata?: Readonly<Record<string, string>>;
};

/** Agent37 sandboxes this host created: create, connect to, list and delete them. */
export interface SandboxesClient {
  /** Creates a sandbox from the bound template and waits until it runs. */
  create(
    options?: CreateSandboxOptions,
  ): Effect.Effect<Agent37Sandbox, Agent37Error, RuntimeContext>;
  /** A handle to a sandbox this binding created. */
  connect(sandboxId: string): Effect.Effect<Agent37Sandbox, Agent37Error, RuntimeContext>;
  /** The details of a sandbox this binding created. */
  get(sandboxId: string): Effect.Effect<sandbox.Instance, Agent37Error, RuntimeContext>;
  /** The sandboxes this binding created that are not being deleted. */
  list(): Effect.Effect<ReadonlyArray<sandbox.Instance>, Agent37Error, RuntimeContext>;
  /**
   * Deletes a sandbox this binding created, with its disk. Deleting one
   * that is gone succeeds.
   */
  delete(sandboxId: string): Effect.Effect<void, Agent37Error, RuntimeContext>;
}

/**
 * Create Agent37 sandboxes at runtime from a {@link Template}, from a
 * Worker, Function or any other host. `Agent37.CreateSandbox(template)`
 * creates them from a template declared or looked up in the stack;
 * `Agent37.CreateSandbox()` from `agent37-base`.
 *
 * On a host (a Worker, Function or other runtime), every sandbox it creates
 * carries the host's stack, stage and logical ID and the binding in its
 * metadata (`alchemy::stack`, `alchemy::stage`, `alchemy::id`,
 * `alchemy::binding`). `list`, `get`, `connect` and `delete` see only those,
 * and fail with `Agent37.SandboxNotOwned` for any other id. With no host (a
 * script), only `alchemy::binding` is set, so they see every sandbox created
 * by a script's binding to the same template. Destroying the stack does not
 * delete them: delete each one when its work is done.
 *
 * Agent37 mints keys only in its dashboard, every key reaches the whole
 * workspace, and the platform signs no workload identity, so no key can be
 * scoped to the sandboxes this binding creates. The host gets the workspace
 * key the stack deploys with, as a secret in its environment: code on the
 * host can reach every sandbox in the workspace, and the metadata filter
 * above is a convenience, not a boundary.
 *
 * ### Creating sandboxes
 * **Example:** One sandbox per request, deleted when the request ends
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class Jobs extends Cloudflare.Worker<Jobs>()(
 *   "Jobs",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const sandboxes = yield* Agent37.CreateSandbox();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const box = yield* Effect.acquireRelease(sandboxes.create(), (created) =>
 *           Effect.ignore(created.delete()),
 *         );
 *         const version = yield* box.exec("node --version");
 *         return yield* HttpServerResponse.json(version);
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.CreateSandboxHttp)),
 * ) {}
 * ```
 *
 * **Example:** From a template declared in the stack
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const AgentTemplate = Agent37.Template("AgentTemplate", { context: "./agent" });
 *
 * export default class Jobs extends Cloudflare.Worker<Jobs>()(
 *   "Jobs",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const sandboxes = yield* Agent37.CreateSandbox(AgentTemplate);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const box = yield* sandboxes.create({ name: "job-42", auto_sleep: true });
 *         return yield* HttpServerResponse.json({ sandboxId: box.sandboxId });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.CreateSandboxHttp)),
 * ) {}
 * ```
 *
 * **Example:** A long-lived sandbox per task, found by metadata
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class Jobs extends Cloudflare.Worker<Jobs>()(
 *   "Jobs",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const sandboxes = yield* Agent37.CreateSandbox();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const task = new URL(request.url, "http://jobs").searchParams.get("task") ?? "default";
 *         const sandboxList = yield* sandboxes.list();
 *         const existing = sandboxList.find((instance) => instance.metadata?.task === task);
 *         let box: Agent37.Agent37Sandbox;
 *         if (existing === undefined) {
 *           box = yield* sandboxes.create({ metadata: { task } });
 *         } else {
 *           box = yield* sandboxes.connect(existing.id);
 *         }
 *         return yield* HttpServerResponse.json({ sandboxId: box.sandboxId });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.CreateSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Working in a sandbox
 * `exec` runs to completion and returns `{ exitCode, stdout, stderr }`; a
 * non-zero exit is returned, not failed. Files of any size go through
 * `files`.
 *
 * **Example:** Commands and files
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class Jobs extends Cloudflare.Worker<Jobs>()(
 *   "Jobs",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const sandboxes = yield* Agent37.CreateSandbox();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const input = yield* request.json;
 *         const box = yield* Effect.acquireRelease(sandboxes.create(), (created) =>
 *           Effect.ignore(created.delete()),
 *         );
 *         yield* box.files.write("job/input.json", JSON.stringify(input));
 *         const run = yield* box.exec("node job.js", { cwd: "/home/node/job", timeout: "5 minutes" });
 *         const output = yield* box.files.read("job/output.bin");
 *         return HttpServerResponse.uint8Array(output, { status: run.exitCode === 0 ? 200 : 500 });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.CreateSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Forking and snapshots
 * **Example:** Fork a prepared sandbox, and save it as a template
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class Jobs extends Cloudflare.Worker<Jobs>()(
 *   "Jobs",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const sandboxes = yield* Agent37.CreateSandbox();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const box = yield* sandboxes.create({ name: "job-42" });
 *         yield* box.exec("npm ci", { cwd: "/home/node/job" });
 *         const copy = yield* box.fork({ name: "job-42-retry" });
 *         yield* box.snapshot("job-base");
 *         return yield* HttpServerResponse.json({ original: box.sandboxId, copy: copy.sandboxId });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Agent37.CreateSandboxHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Sandbox
 */
export interface CreateSandbox extends Binding.Service<
  CreateSandbox,
  "Agent37.CreateSandbox",
  (base?: Template) => Effect.Effect<SandboxesClient>
> {}

export const CreateSandbox = Binding.Service<CreateSandbox>("Agent37.CreateSandbox");
