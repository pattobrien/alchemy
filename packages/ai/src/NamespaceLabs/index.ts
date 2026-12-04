/**
 * `AI.Sandboxes` on Namespace devboxes.
 *
 * @module
 */
import * as NamespaceLabs from "@alchemy.run/namespacelabs";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * A floor on how long a devbox keeps running after its last use, set as
   * its `busyEnsureMinimumDuration` when the devbox is created. It takes
   * effect only above 15 minutes, and devboxes created before a change keep
   * their value.
   * @default Namespace's own window: roughly 10 to 17 minutes after the last use
   */
  readonly idleTimeout?: Duration.Input;
}

/** The label a sandbox's devbox carries its key in. */
export const SANDBOX_KEY_LABEL = "ai-sandbox-key";

const OPEN_HANDLES = 64;

/**
 * Run a harness's sandboxes on Namespace devboxes, each created from
 * `base`. A sandbox is one devbox per key and host: its name is the key
 * and a hash of the binding's owner, and it carries the key as a label.
 * `suspend` stops the devbox and keeps its workspace; `remove` expires it.
 * Destroying the host's stack expires every devbox the Layer made.
 *
 * Namespace stops a devbox roughly 10 to 17 minutes after its last use:
 * the devbox handle holds a Namespace task marker while it is in use and
 * for 2 minutes after, and while a marker is held Namespace moves
 * the deadline about 15 minutes away once about 10 minutes remain. A new
 * activation runs at least 15 minutes on Linux and about 30 on macOS.
 * `idleTimeout` can only lengthen this. The next `open` activates a
 * stopped devbox again.
 *
 * `open` reuses the handle it opened last for the key once the devbox
 * answers a ping through it, so a tool call on a warm sandbox makes no
 * devbox API call: only commands run. When the ping fails, `open`
 * looks the devbox up again and activates it if it is stopped.
 *
 * Commands run as `devbox` on Linux and as `runner` in the macOS GUI
 * session, so `screencapture` works from a tool call. Pi cannot run on
 * macOS: its `pi-env` install is Linux-only.
 *
 * **Example:** Linux sandboxes
 * ```typescript
 * import * as AINamespaceLabs from "@alchemy.run/ai/NamespaceLabs";
 * import * as NamespaceLabs from "@alchemy.run/namespacelabs";
 *
 * export const Sandbox = AINamespaceLabs.Sandboxes(
 *   NamespaceLabs.DevboxBlueprint("Base", {
 *     name: "agents-linux",
 *     instance: {
 *       shape: { virtualCpu: 2, memoryMegabytes: 4096, machineArch: "amd64", os: "linux" },
 *       linux: { imageName: "builtin:default" },
 *     },
 *     volumeSizeGb: 10,
 *     accessMode: "USER_PRIVATE",
 *   }),
 *   { idleTimeout: "30 minutes" },
 * );
 * ```
 *
 * **Example:** macOS sandboxes for tools that use the desktop
 * ```typescript
 * export const Sandbox = AINamespaceLabs.Sandboxes(
 *   NamespaceLabs.DevboxBlueprint("Mac", {
 *     name: "agents-macos",
 *     instance: {
 *       shape: {
 *         virtualCpu: 6,
 *         memoryMegabytes: 14336,
 *         machineArch: "arm64",
 *         os: "macos",
 *         selectors: [
 *           { name: "macos.version", value: "27.x" },
 *           { name: "macos.purpose", value: "githubrunner" },
 *         ],
 *       },
 *     },
 *     volumeSizeGb: 150,
 *     accessMode: "TENANT_WIDE",
 *     type: "TYPE_GENERAL",
 *     persistenceMode: "PERSISTENCE_MODE_WORKSPACE",
 *   }),
 * );
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/namespacelabs
 */
export const Sandboxes = <E, R>(
  base: Effect.Effect<NamespaceLabs.DevboxBlueprint, E, R>,
  options: SandboxesOptions = {},
) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const devboxes = yield* NamespaceLabs.CreateDevbox(yield* base);
      const opened = yield* Ref.make<ReadonlyMap<string, NamespaceLabs.NamespaceDevbox>>(new Map());
      const nameOf = (key: string) => Effect.map(devboxes.ownerId, (owner) => `${key}-${owner}`);

      const remember = (key: string, devbox: NamespaceLabs.NamespaceDevbox) =>
        Ref.update(opened, (map) => {
          const next = new Map(map);
          next.delete(key);
          next.set(key, devbox);
          for (const oldest of next.keys()) {
            if (next.size <= OPEN_HANDLES) break;
            next.delete(oldest);
          }
          return next;
        });

      const forget = (key: string) =>
        Ref.update(opened, (map) => {
          const next = new Map(map);
          next.delete(key);
          return next;
        });

      const lookUp = Effect.fn(function* (key: string) {
        const name = yield* nameOf(key);
        const existing = yield* devboxes.get(name);
        if (existing === undefined) {
          return yield* devboxes.create({
            name,
            labels: { [SANDBOX_KEY_LABEL]: key },
            ...(options.idleTimeout !== undefined ? { idleTimeout: options.idleTimeout } : {}),
          });
        }
        if ((yield* existing.state()) === "stopped") yield* existing.activate();
        return existing;
      });

      return {
        open: (key) =>
          Effect.gen(function* () {
            const cached = (yield* Ref.get(opened)).get(key);
            if (cached !== undefined && Result.isSuccess(yield* Effect.result(cached.ping()))) {
              return cached;
            }
            const devbox = yield* lookUp(key).pipe(
              Effect.retry({
                while: (error) => error._tag === "DevboxAlreadyExists",
                schedule: Schedule.spaced("3 seconds"),
                times: 10,
              }),
            );
            yield* remember(key, devbox);
            return devbox;
          }),
        suspend: Effect.fn(function* (key) {
          yield* forget(key);
          const existing = yield* devboxes.get(yield* nameOf(key));
          if (existing === undefined) return;
          if ((yield* existing.state()) === "running") yield* existing.stop();
        }),
        remove: Effect.fn(function* (key) {
          yield* forget(key);
          const name = yield* nameOf(key);
          yield* devboxes.expire(name);
          const others = yield* devboxes.list({ labels: { [SANDBOX_KEY_LABEL]: key } });
          yield* Effect.forEach(
            others.filter((devbox) => devbox.name !== name),
            (devbox) => devboxes.expire(devbox.name),
            { discard: true },
          );
        }),
      };
    }),
  ).pipe(Layer.provide(NamespaceLabs.CreateDevboxHttp));
