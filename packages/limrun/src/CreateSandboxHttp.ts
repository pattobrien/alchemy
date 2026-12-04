import { instanceConnectionFor } from "@distilled.cloud/limrun";
import * as limrun from "@distilled.cloud/limrun/limrun";
import * as LimrunRetry from "@distilled.cloud/limrun/Retry";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { CreateSandbox, type SandboxesClient } from "./CreateSandbox.ts";
import { SandboxWaitTimedOut } from "./Errors.ts";
import { isGone, toGoDuration, waitUntilReady } from "./internal/Instance.ts";
import { labelSelector } from "./internal/Ownership.ts";
import { makeSandboxHandle } from "./internal/SandboxHandle.ts";
import { checkSnapshotPermissions, restoreSnapshot, waitUntilSaved } from "./internal/Snapshot.ts";
import { bindLimrun, bindOwnerLabels } from "./LimrunBindings.ts";

/**
 * HTTP implementation of {@link CreateSandbox}: Limrun's control plane and
 * each sandbox's guest API, with the deployer's API key. Works on any host
 * with `fetch` and `WebSocket`.
 *
 * ### Provide the layer
 * **Example:** On a Cloudflare Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const sandboxes = yield* Limrun.CreateSandbox();
 *   // ...
 * }).pipe(Effect.provide(Limrun.CreateSandboxHttp))
 * ```
 *
 * @layer
 * @product Sandbox
 * @provides Limrun.CreateSandbox
 */
export const CreateSandboxHttp = Layer.succeed(
  CreateSandbox,
  Effect.fn("Limrun.CreateSandbox")(function* () {
    const auth = yield* bindLimrun;
    const owner = yield* bindOwnerLabels;

    const client: SandboxesClient = {
      create: Effect.fn("Limrun.CreateSandbox.create")(function* (options = {}) {
        if (options.snapshot !== undefined && options.role !== undefined) {
          yield* checkSnapshotPermissions(options.snapshot, options.role.permissions);
        }
        const ownerLabels = yield* owner;
        const created = yield* auth.authorize(
          limrun
            .createMacosInstance({
              wait: true,
              metadata: {
                labels: { ...options.labels, ...ownerLabels },
                ...(options.displayName === undefined ? {} : { displayName: options.displayName }),
                ...(options.name === undefined ? {} : { name: options.name }),
              },
              spec: {
                ...(options.size === undefined ? {} : { size: options.size }),
                ...(options.jurisdiction === undefined
                  ? {}
                  : { jurisdiction: options.jurisdiction }),
                ...(options.inactivityTimeout === undefined
                  ? {}
                  : { inactivityTimeout: toGoDuration(options.inactivityTimeout) }),
                ...(options.hardTimeout === undefined
                  ? {}
                  : { hardTimeout: toGoDuration(options.hardTimeout) }),
                ...(options.role === undefined
                  ? {}
                  : { role: { permissions: options.role.permissions } }),
              },
            })
            .pipe(LimrunRetry.none),
        );
        const ready = yield* Effect.gen(function* () {
          const ready = yield* waitUntilReady(
            (id) => auth.authorize(limrun.getMacosInstance({ id })),
            created,
          );
          if (options.snapshot !== undefined) {
            yield* restoreSnapshot(ready.metadata.id, options.snapshot, (message) =>
              Effect.logInfo(message),
            ).pipe(
              Effect.provide(Layer.mergeAll(instanceConnectionFor(ready), FetchHttpClient.layer)),
            );
          }
          return ready;
        }).pipe(
          Effect.onError(() =>
            auth
              .authorize(limrun.deleteMacosInstance({ id: created.metadata.id }))
              .pipe(Effect.ignore),
          ),
        );
        return makeSandboxHandle(auth, ready);
      }),
      connect: (sandboxId) =>
        auth
          .authorize(limrun.getMacosInstance({ id: sandboxId }))
          .pipe(Effect.map((instance) => makeSandboxHandle(auth, instance))),
      get: (sandboxId) => auth.authorize(limrun.getMacosInstance({ id: sandboxId })),
      list: (options) =>
        auth
          .authorize(
            Stream.runCollect(
              limrun.listMacosInstances.items({
                ...(options?.labels === undefined
                  ? {}
                  : { labelSelector: labelSelector(options.labels) }),
                ...(options?.state === undefined ? {} : { state: options.state }),
              }),
            ),
          )
          .pipe(Effect.map((all) => Array.from(all))),
      delete: (sandboxId) =>
        auth.authorize(limrun.deleteMacosInstance({ id: sandboxId })).pipe(Effect.asVoid),
      waitUntilSaved: Effect.fn("Limrun.CreateSandbox.waitUntilSaved")(function* (sandboxId) {
        const state = yield* auth.authorize(
          limrun.getMacosInstance({ id: sandboxId }).pipe(
            Effect.map((instance) => instance.status.state),
            Effect.catchTag("InstanceNotFound", () =>
              Effect.succeed<limrun.MacOSInstanceState>("terminated"),
            ),
            Effect.repeat({
              schedule: Schedule.spaced("500 millis"),
              until: isGone,
              times: 60,
            }),
          ),
        );
        if (!isGone(state)) {
          return yield* new SandboxWaitTimedOut({
            message: `Sandbox ${sandboxId} still reads ${state} 30 seconds after it was ended`,
            sandboxId,
            state,
          });
        }
        return yield* auth.authorize(
          waitUntilSaved(sandboxId, (message) => Effect.logInfo(message)),
        );
      }),
      deleteSnapshot: Effect.fn("Limrun.CreateSandbox.deleteSnapshot")(function* (key) {
        const assets = yield* auth.authorize(
          limrun.listAssets({ nameFilter: key, kindFilter: "MacOSSnapshot" }),
        );
        yield* Effect.forEach(
          assets.filter((asset) => asset.name === key),
          (asset) => auth.authorize(limrun.deleteAsset({ assetId: asset.id })),
          { discard: true },
        );
      }),
    };
    return client;
  }),
);
