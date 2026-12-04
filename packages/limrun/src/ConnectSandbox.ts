import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Sandbox } from "./Sandbox.ts";
import type { ConnectedSandbox } from "./SandboxClient.ts";

/**
 * Work with one {@link Sandbox} declared in the stack, from a Worker,
 * Function or any other host: run commands and processes, read and write
 * files, connect to its ports. The handle has the same operations as the
 * sandboxes `CreateSandbox` returns, except `delete`; its `sandboxId` is an
 * Effect, read at runtime.
 *
 * Limrun ends a sandbox after its `inactivityTimeout`; commands and file
 * calls reset that timer. Calls into an ended sandbox fail until the next
 * deploy creates a new one.
 *
 * Limrun has no API to mint or scope an API key and no federation an
 * Alchemy host can use, so the host gets the deployer's own
 * organization-wide API key, bound as a secret.
 *
 * ### Running commands in a declared sandbox
 * **Example:** Run a build on request
 * ```typescript
 * const mac = yield* Limrun.ConnectSandbox(Mac);
 * return {
 *   fetch: Effect.gen(function* () {
 *     const build = yield* mac.exec("git pull && npm test", { cwd: "/Users/limrun/repo" });
 *     return yield* HttpServerResponse.json(build);
 *   }),
 * };
 * ```
 *
 * ### Files
 * **Example:** Read a build log
 * ```typescript
 * const log = yield* mac.files.readText("/Users/limrun/repo/build.log");
 * ```
 *
 * @binding
 * @product Sandbox
 */
export interface ConnectSandbox extends Binding.Service<
  ConnectSandbox,
  "Limrun.ConnectSandbox",
  (sandbox: Sandbox) => Effect.Effect<ConnectedSandbox>
> {}

export const ConnectSandbox = Binding.Service<ConnectSandbox>("Limrun.ConnectSandbox");
