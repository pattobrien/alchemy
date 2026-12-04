import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Agent37Bindings from "./Agent37Bindings.ts";
import { ConnectSandbox } from "./ConnectSandbox.ts";
import { makeConnectedSandbox, resolveSandboxOperations } from "./internal/SandboxHandle.ts";
import type { Sandbox } from "./Sandbox.ts";

/**
 * HTTP implementation of {@link ConnectSandbox}: Agent37's Sandbox API with
 * the workspace key the stack deploys with. Agent37 has no scoped keys, so
 * the host can reach every sandbox in the workspace. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Cloudflare Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const devBox = yield* Agent37.ConnectSandbox(DevBox);
 *   // ...
 * }).pipe(Effect.provide(Agent37.ConnectSandboxHttp))
 * ```
 *
 * @layer
 * @product Sandbox
 * @provides Agent37.ConnectSandbox
 */
export const ConnectSandboxHttp = Layer.effect(
  ConnectSandbox,
  Effect.gen(function* () {
    const ops = yield* resolveSandboxOperations;
    const bind = yield* Agent37Bindings.Bind;
    return Effect.fn("Agent37.ConnectSandbox")(function* (sandbox: Sandbox) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`Agent37.ConnectSandbox(${sandbox})`();
      }
      const sandboxId = yield* sandbox.sandboxId;
      return makeConnectedSandbox(ops, sandboxId);
    });
  }),
);
