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
 * Every sandbox it creates carries the host's stack, stage and logical ID
 * and the binding in its metadata (`alchemy::stack`, `alchemy::stage`,
 * `alchemy::id`, `alchemy::binding`). `list`, `get`, `connect` and `delete`
 * see only those, and fail with `Agent37.SandboxNotOwned` for any other id.
 * Destroying the stack does not delete them: delete each one when its work
 * is done.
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
 * const sandboxes = yield* Agent37.CreateSandbox();
 * // in fetch:
 * const box = yield* Effect.acquireRelease(sandboxes.create(), (box) => Effect.ignore(box.delete()));
 * const result = yield* box.exec("node --version");
 * ```
 *
 * **Example:** From a template declared in the stack
 * ```typescript
 * const agent = yield* Agent37.Template("Agent", { context: "./agent" });
 * const sandboxes = yield* Agent37.CreateSandbox(agent);
 * const box = yield* sandboxes.create({ name: "job-42", auto_sleep: true });
 * ```
 *
 * **Example:** A long-lived sandbox per task, found by metadata
 * ```typescript
 * const existing = (yield* sandboxes.list()).find((box) => box.metadata?.task === task);
 * const box = existing
 *   ? yield* sandboxes.connect(existing.id)
 *   : yield* sandboxes.create({ metadata: { task } });
 * ```
 *
 * ### Working in a sandbox
 * `exec` runs to completion and returns `{ exitCode, stdout, stderr }`; a
 * non-zero exit is returned, not failed. Files of any size go through
 * `files`.
 *
 * **Example:** Commands and files
 * ```typescript
 * yield* box.files.write("job/input.json", JSON.stringify(input));
 * const run = yield* box.exec("node job.js", { cwd: "/home/node/job", timeout: "5 minutes" });
 * const output = yield* box.files.read("job/output.bin");
 * ```
 *
 * ### Forking and snapshots
 * **Example:** Fork a prepared sandbox, and save it as a template
 * ```typescript
 * const copy = yield* box.fork({ name: "job-42-retry" });
 * yield* box.snapshot("job-base");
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
