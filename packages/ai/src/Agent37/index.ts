/**
 * `AI.Sandboxes` on Agent37.
 *
 * @module
 */
import * as Agent37 from "@alchemy.run/agent37";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";

/** Options of {@link Sandboxes}: how each sandbox is created. */
export type SandboxesOptions = Omit<Agent37.CreateSandboxOptions, "metadata" | "name">;

/** The metadata key a sandbox carries its key in. */
export const SANDBOX_KEY_METADATA = "ai-sandbox-key";

const ASLEEP = new Set<Agent37.SandboxState>(["stopped", "sleeping"]);

const SETTLING = new Set<Agent37.SandboxState>([
  "provisioning",
  "starting",
  "restarting",
  "updating",
  "waking",
  "stopping",
]);

/**
 * Run a harness's sandboxes on Agent37, each created from `base`, or from
 * `agent37-base` without one. A sandbox is found again by its key, which it
 * carries in its metadata and as its name. `suspend` puts it to sleep, which
 * keeps its disk and bills the disk alone; the next `open` wakes it.
 * `remove` deletes it with its disk. Destroying the host's stack does not
 * delete them: `remove` each key when its work is done.
 *
 * Agent37 has no idempotent create, so two `open`s of a new key may both
 * create a sandbox. Each then lists the key's sandboxes, keeps the oldest
 * and deletes its own if it is not that one, so both return the same one.
 *
 * **Example:** Sandboxes from `agent37-base`, asleep after 10 idle minutes
 * ```typescript
 * import * as AIAgent37 from "@alchemy.run/ai/Agent37";
 *
 * export const Sandbox = AIAgent37.Sandboxes(undefined, {
 *   auto_sleep: true,
 *   idle_timeout_seconds: 600,
 * });
 * ```
 *
 * **Example:** Sandboxes from a template built in the stack
 * ```typescript
 * import * as AIAgent37 from "@alchemy.run/ai/Agent37";
 * import * as Agent37 from "@alchemy.run/agent37";
 *
 * export const Sandbox = AIAgent37.Sandboxes(
 *   Agent37.Template("Checkout", { context: "./sandbox" }),
 *   { resources: { cpu: 4, memory: 8 } },
 * );
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/agent37
 * @product Agent37
 */
export const Sandboxes = <E = never, R = never>(
  base?: Effect.Effect<Agent37.Template, E, R>,
  options: SandboxesOptions = {},
) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const sandboxes = yield* Agent37.CreateSandbox(base === undefined ? undefined : yield* base);

      const find = (key: string) =>
        Effect.map(sandboxes.list(), (instances) =>
          instances
            .filter((instance) => instance.metadata?.[SANDBOX_KEY_METADATA] === key)
            .sort((a, b) => a.created - b.created || a.id.localeCompare(b.id)),
        );

      const awake = Effect.fn(function* (sandboxId: string) {
        const box = yield* sandboxes.connect(sandboxId);
        const settled = SETTLING.has(box.info.status)
          ? yield* box.describe().pipe(
              Effect.repeat({
                schedule: Schedule.spaced("1 second"),
                while: (current) => SETTLING.has(current.status),
                times: 45,
              }),
            )
          : box.info;
        if (ASLEEP.has(settled.status)) yield* box.resume();
        return box;
      });

      const create = Effect.fn(function* (key: string) {
        const created = yield* sandboxes.create({
          ...options,
          name: key,
          metadata: { [SANDBOX_KEY_METADATA]: key },
        });
        const [kept] = yield* find(key);
        if (kept === undefined || kept.id === created.sandboxId) return created;
        yield* created.delete();
        return yield* awake(kept.id);
      });

      return {
        open: Effect.fn(function* (key) {
          const [existing] = yield* find(key);
          return existing === undefined ? yield* create(key) : yield* awake(existing.id);
        }),
        suspend: Effect.fn(function* (key) {
          const found = yield* find(key);
          yield* Effect.forEach(
            found.filter((instance) => instance.status === "running"),
            (instance) => Effect.flatMap(sandboxes.connect(instance.id), (box) => box.sleep()),
            { discard: true },
          );
        }),
        remove: Effect.fn(function* (key) {
          const found = yield* find(key);
          yield* Effect.forEach(found, (instance) => sandboxes.delete(instance.id), {
            discard: true,
          });
        }),
      };
    }),
  ).pipe(Layer.provide(Agent37.CreateSandboxHttp));
