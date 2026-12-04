import * as limrun from "@distilled.cloud/limrun/limrun";
import * as LimrunRetry from "@distilled.cloud/limrun/Retry";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { CreateSandbox, type SandboxesClient } from "./CreateSandbox.ts";
import { SandboxTerminated, SandboxWaitTimedOut } from "./Errors.ts";
import { isGone, toGoDuration } from "./internal/Instance.ts";
import { labelSelector } from "./internal/Ownership.ts";
import { makeSandboxHandle } from "./internal/SandboxHandle.ts";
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

    const awaitReady = (instance: limrun.MacOSInstance) =>
      instance.status.state === "ready"
        ? Effect.succeed(instance)
        : auth.authorize(limrun.getMacosInstance({ id: instance.metadata.id })).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("2 seconds"),
              until: (got) => got.status.state === "ready" || isGone(got.status.state),
              times: 25,
            }),
          );

    const client: SandboxesClient = {
      create: Effect.fn("Limrun.CreateSandbox.create")(function* (options = {}) {
        const created = yield* auth.authorize(
          limrun
            .createMacosInstance({
              wait: true,
              metadata: {
                labels: { ...options.labels, ...(yield* owner) },
                ...(options.displayName === undefined ? {} : { displayName: options.displayName }),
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
              },
            })
            .pipe(LimrunRetry.none),
        );
        const ready = yield* Effect.gen(function* () {
          const ready = yield* awaitReady(created);
          if (isGone(ready.status.state)) {
            return yield* new SandboxTerminated({
              message: `Limrun ended sandbox ${ready.metadata.id} before it was ready`,
              sandboxId: ready.metadata.id,
              reason: ready.status.errorMessage ?? ready.status.terminationReason,
            });
          }
          if (ready.status.state !== "ready") {
            return yield* new SandboxWaitTimedOut({
              message: `Sandbox ${ready.metadata.id} was not ready within 50 seconds`,
              sandboxId: ready.metadata.id,
              state: ready.status.state,
            });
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
    };
    return client;
  }),
);
