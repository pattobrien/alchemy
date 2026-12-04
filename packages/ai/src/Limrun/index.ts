/**
 * `AI.Sandboxes` on Limrun.
 *
 * @module
 */
import * as Limrun from "@alchemy.run/limrun";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * How long a sandbox may go without commands or file calls before Limrun ends it.
   * @default "10 minutes"
   */
  readonly inactivityTimeout?: Limrun.CreateSandboxOptions["inactivityTimeout"];
}

/**
 * Run a harness's sandboxes on Limrun. Each sandbox is a macOS virtual
 * machine: the user is `limrun`, the shell is zsh, and `node` is installed.
 * A sandbox is found again by a `key` label.
 *
 * Limrun can't stop a sandbox and start it again, but it saves a sandbox's
 * disk as a snapshot when the sandbox ends. So `suspend` ends the sandbox,
 * and the next `open` creates one that restores the disk, as does the
 * first `open` after Limrun ends an idle sandbox. `remove` ends the
 * sandbox and deletes its snapshot, so the next `open` starts empty. Each
 * key's snapshot is the asset `ai-sandboxes/<key>`.
 *
 * A snapshot holds the home folder, `/Users/limrun`, and `/Users/Shared`.
 * Files in `/tmp` and `/var/tmp` are not kept.
 *
 * A sandbox has no terminal and no stdin for a running process, and no
 * public address.
 *
 * The host gets your organization-wide Limrun API key, as
 * `Limrun.CreateSandbox` does.
 *
 * **Example:** Sandboxes on Limrun
 * ```typescript
 * import * as AILimrun from "@alchemy.run/ai/Limrun";
 *
 * export const Sandbox = AILimrun.Sandboxes();
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/limrun
 */
export const Sandboxes = (options: SandboxesOptions = {}) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const sandboxes = yield* Limrun.CreateSandbox();
      const snapshotKey = (key: string) => `ai-sandboxes/${key}`;
      const isEnded = (sandbox: { readonly status: { readonly state: string } }) =>
        sandbox.status.state === "terminating" || sandbox.status.state === "terminated";
      const answering = (sandboxId: string) =>
        sandboxes.connect(sandboxId).pipe(
          Effect.tap((sandbox) => sandbox.files.list("/tmp")),
          Effect.catchTag(["InstanceNotFound", "InstanceNotRunning"], () => Effect.undefined),
        );
      const waitUntilSaved = (sandboxIds: ReadonlyArray<string>) =>
        Effect.forEach(sandboxIds, (sandboxId) => sandboxes.waitUntilSaved(sandboxId), {
          concurrency: "unbounded",
          discard: true,
        });
      const end = Effect.fn(function* (key: string) {
        const found = yield* sandboxes.list({ labels: { key } });
        yield* Effect.forEach(
          found.filter((sandbox) => !isEnded(sandbox)),
          (sandbox) => sandboxes.delete(sandbox.metadata.id),
          { discard: true },
        );
        return found.map((sandbox) => sandbox.metadata.id);
      });

      return {
        open: Effect.fn(function* (key) {
          const found = yield* sandboxes.list({ labels: { key } });
          const ended = found.filter(isEnded).map((sandbox) => sandbox.metadata.id);
          for (const candidate of found.filter((sandbox) => sandbox.status.state === "ready")) {
            const sandbox = yield* answering(candidate.metadata.id);
            if (sandbox !== undefined) return sandbox;
            ended.push(candidate.metadata.id);
          }
          yield* waitUntilSaved(ended);
          const snapshot = snapshotKey(key);
          return yield* sandboxes.create({
            labels: { key },
            inactivityTimeout: options.inactivityTimeout ?? "10 minutes",
            snapshot: { key: snapshot },
            role: {
              permissions: ["read", "create", "upload", "update"].map(
                (verb) => `asset:name/${snapshot}:${verb}`,
              ),
            },
          });
        }),
        suspend: Effect.fn(function* (key) {
          yield* end(key);
        }),
        remove: Effect.fn(function* (key) {
          yield* waitUntilSaved(yield* end(key));
          yield* sandboxes.deleteSnapshot(snapshotKey(key));
        }),
      };
    }),
  ).pipe(Layer.provide(Limrun.CreateSandboxHttp));
