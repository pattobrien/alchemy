import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ConnectSandbox } from "./ConnectSandbox.ts";
import { makeConnectedSandbox } from "./internal/SandboxHandle.ts";
import { bindLimrun } from "./LimrunBindings.ts";
import type { Sandbox } from "./Sandbox.ts";

/**
 * HTTP implementation of {@link ConnectSandbox}: Limrun's control plane and
 * the sandbox's guest API, with the deployer's API key. Works on any host
 * with `fetch` and `WebSocket`.
 *
 * ### Provide the layer
 * **Example:** On a Cloudflare Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const mac = yield* Limrun.ConnectSandbox(Mac);
 *   // ...
 * }).pipe(Effect.provide(Limrun.ConnectSandboxHttp))
 * ```
 *
 * @layer
 * @product Sandbox
 * @provides Limrun.ConnectSandbox
 */
export const ConnectSandboxHttp = Layer.succeed(
  ConnectSandbox,
  Effect.fn("Limrun.ConnectSandbox")(function* (sandbox: Sandbox) {
    const auth = yield* bindLimrun;
    const sandboxId = yield* sandbox.sandboxId.asEffect();
    return makeConnectedSandbox(auth, sandboxId);
  }),
);
