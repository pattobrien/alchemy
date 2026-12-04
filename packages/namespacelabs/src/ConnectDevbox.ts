import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Devbox } from "./Devbox.ts";
import type { ConnectedDevbox } from "./DevboxClient.ts";

/**
 * Work with one {@link Devbox} declared at deploy, from a Worker or any
 * other host: run commands, stream processes, read and write files, open
 * terminals, call ports, stop it and activate it, over Namespace's
 * `RunCommand` API. A devbox declared with a `shape` gets its workload token
 * held to `ACCESS_LEVEL_RESTRICTED`. A devbox created from a blueprint takes
 * its workload token from the blueprint when it is created: pass the
 * `DevboxBlueprint` resource as `blueprint` and the binding restricts that
 * blueprint's token too. The devbox's OS is read at runtime.
 *
 * The host's control token reaches only this devbox: `devbox` `activate`,
 * `create`, `fetch`, `list` and `update` on its name, with no `expire`.
 * `instance` `exec` and `get` and `instance/ingress` `register` and `list`
 * are on every instance in the tenant, because Namespace scopes them only by
 * instance id and the devbox gets a new one on every activation. A separate
 * ingress token with only `ingress` `access` is the one credential the
 * devbox sees. A Cloudflare Worker issues no OIDC token, so Namespace's trust
 * relationships cannot federate it, and both tokens are keys bound as
 * secrets.
 *
 * ### Running Commands in a Devbox
 * **Example:** Pull and test on request
 * ```typescript
 * const box = yield* NamespaceLabs.ConnectDevbox(Box);
 * return {
 *   fetch: Effect.gen(function* () {
 *     yield* box.activate();
 *     const test = yield* box.exec("git pull && pnpm test", { cwd: "/workspaces/repo" });
 *     return yield* HttpServerResponse.json(test);
 *   }),
 * };
 * ```
 *
 * @binding
 * @product Devbox
 */
export interface ConnectDevbox extends Binding.Service<
  ConnectDevbox,
  "NamespaceLabs.ConnectDevbox",
  (devbox: Devbox) => Effect.Effect<ConnectedDevbox>
> {}

export const ConnectDevbox = Binding.Service<ConnectDevbox>("NamespaceLabs.ConnectDevbox");
