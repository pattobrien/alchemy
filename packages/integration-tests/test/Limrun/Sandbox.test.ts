import * as Limrun from "@alchemy.run/limrun";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as LimrunSdk from "@distilled.cloud/limrun";
import * as limrun from "@distilled.cloud/limrun/limrun";
import * as macos from "@distilled.cloud/limrun/macos";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { INSTANCES } from "./fixtures/limit.ts";

const { test } = Test.make({ providers: Limrun.providers(), limit: INSTANCES });

const tags = ["provider:limrun", "provider:limrun:sandbox", "live"];

const lifetime = { inactivityTimeout: "3 minutes", hardTimeout: "15 minutes" } as const;

const observe = (sandboxId: string) =>
  limrun.getMacosInstance({ id: sandboxId }).pipe(
    Effect.map((instance): limrun.GetMacosInstanceResponse | undefined => instance),
    Effect.catchTag("InstanceNotFound", () => Effect.undefined),
  );

const isGone = (instance: limrun.GetMacosInstanceResponse | undefined) =>
  instance === undefined ||
  instance.status.state === "terminating" ||
  instance.status.state === "terminated";

const expectGone = (sandboxId: string) =>
  observe(sandboxId).pipe(
    Effect.repeat({ schedule: Schedule.spaced("1 second"), until: isGone, times: 15 }),
    Effect.map((instance) => expect(isGone(instance)).toBe(true)),
  );

/**
 * End a sandbox the way Limrun does, and wait until ten reads in a row agree.
 * Limrun's reads lag a delete: for about a second one can still report
 * `ready`, and a deploy that reads it plans a no-op.
 */
const endOutOfBand = (sandboxId: string) =>
  Effect.gen(function* () {
    yield* limrun.deleteMacosInstance({ id: sandboxId });
    const agreed = yield* Ref.make(0);
    const reads = yield* observe(sandboxId).pipe(
      Effect.flatMap((instance) =>
        Ref.updateAndGet(agreed, (count) => (isGone(instance) ? count + 1 : 0)),
      ),
      Effect.repeat({
        schedule: Schedule.spaced("300 millis"),
        until: (count) => count >= 10,
        times: 40,
      }),
    );
    expect(reads).toBe(10);
  });

const guestHardware = (sandboxId: string) =>
  Effect.gen(function* () {
    const instance = yield* limrun.getMacosInstance({ id: sandboxId });
    const connection = LimrunSdk.instanceConnectionFor(instance);
    const { execId } = yield* macos
      .createExec({
        command: "run",
        commandLine: "sysctl -n hw.ncpu hw.memsize",
        timeoutSeconds: 20,
      })
      .pipe(Effect.provide(connection));
    const events = yield* Stream.runCollect(macos.streamExecEvents({ execId })).pipe(
      Effect.provide(connection),
    );
    const [cpus, memory] = Array.from(events).flatMap((event) =>
      event._tag === "Stdout" ? [Number(event.line.trim())] : [],
    );
    return { cpus, memoryGiB: Math.round((memory ?? 0) / 2 ** 30) };
  });

const snapshotKeyOf = (stage: string, logicalId: string) =>
  `alchemy-test/${stage.toLowerCase().replaceAll(/[^a-z0-9-]/g, "-")}/${logicalId.toLowerCase()}`;

const snapshotRole = (key: string) => ({
  permissions: ["read", "create", "upload", "update"].map((verb) => `asset:name/${key}:${verb}`),
});

const onGuest = <A, E, R>(sandboxId: string, call: Effect.Effect<A, E, R>) =>
  limrun
    .getMacosInstance({ id: sandboxId })
    .pipe(
      Effect.flatMap((instance) =>
        call.pipe(Effect.provide(LimrunSdk.instanceConnectionFor(instance))),
      ),
    );

const readGuestText = (sandboxId: string, path: string) =>
  onGuest(
    sandboxId,
    macos.getFile({ path }).pipe(
      Effect.flatMap((file) => Stream.runCollect(file.body)),
      Effect.map((chunks) =>
        Array.from(chunks)
          .map((chunk) => new TextDecoder().decode(chunk))
          .join(""),
      ),
    ),
  );

const snapshotAssets = (key: string) =>
  limrun
    .listAssets({ nameFilter: key, kindFilter: "MacOSSnapshot" })
    .pipe(Effect.map((assets) => assets.filter((asset) => asset.name === key)));

const deleteSnapshotAssets = (key: string) =>
  snapshotAssets(key).pipe(
    Effect.flatMap((assets) =>
      Effect.forEach(assets, (asset) => limrun.deleteAsset({ assetId: asset.id })),
    ),
  );

const expectSavedFrom = (key: string, sandboxId: string) =>
  snapshotAssets(key).pipe(
    Effect.map((assets) => assets.find((asset) => asset.metadata?.sourceInstanceId === sandboxId)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (asset) => asset !== undefined,
      times: 30,
    }),
    Effect.map((asset) => expect(asset?.publishedAt).toBeDefined()),
  );

const expectNoSnapshotAssets = (key: string) =>
  snapshotAssets(key).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (assets) => assets.length === 0,
      times: 10,
    }),
    Effect.map((assets) => expect(assets).toEqual([])),
  );

const liveInstancesOf = (logicalId: string, stage: string) =>
  limrun
    .listMacosInstances({ labelSelector: `alchemy.id=${logicalId},alchemy.stage=${stage}` })
    .pipe(Effect.map((instances) => instances.filter((instance) => !isGone(instance))));

describe.sequential("Limrun.Sandbox", () => {
  test.provider(
    "create a ready sandbox, plan no change on an unchanged redeploy, and destroy it",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const program = Effect.gen(function* () {
          return yield* Limrun.Sandbox("Box", { ...lifetime, labels: { purpose: "lifecycle" } });
        });

        const box = yield* stack.deploy(program);
        const created = yield* observe(box.sandboxId);
        expect(created?.status.state).toBe("ready");
        expect(created?.metadata.labels?.["alchemy.id"]).toBe("Box");
        expect(created?.metadata.labels?.["alchemy.stage"]).toBe(stack.stage);
        expect(created?.metadata.labels?.purpose).toBe("lifecycle");
        expect(box.kind).toBe("macos");
        expect(box.labels).toEqual({ purpose: "lifecycle" });
        expect(box.organizationId).toBe(created?.metadata.organizationId);
        expect(box.region).toBe(created?.spec.region);
        expect(box.createdAt).toBe(created?.metadata.createdAt);
        expect(box.inactivityTimeout).toBe("3m0s");
        expect(box.hardTimeout).toBe("15m0s");
        expect(box.apiUrl).toBe(created?.status.apiUrl);

        const plan = yield* stack.plan(program);
        expect(plan.resources.Box.action).toBe("noop");

        yield* stack.destroy();
        yield* expectGone(box.sandboxId);
        expect((yield* observe(box.sandboxId))?.status.terminationReason).toBe("UserRequested");
      }),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "lookup references a sandbox the stack doesn't manage, and destroy leaves it running",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const target = yield* limrun.createMacosInstance({
          wait: true,
          metadata: { labels: { purpose: "lookup-target" } },
          spec: { inactivityTimeout: "3m", hardTimeout: "15m" },
        });
        const sandboxId = target.metadata.id;

        yield* Effect.gen(function* () {
          const found = yield* stack.deploy(
            Effect.gen(function* () {
              const box = Limrun.Sandbox.lookup({ sandboxId });
              return {
                sandboxId: box.sandboxId,
                labels: box.labels,
                organizationId: box.organizationId,
                apiUrl: box.apiUrl,
              };
            }),
          );
          const observed = yield* observe(sandboxId);
          expect(found).toEqual({
            sandboxId,
            labels: { purpose: "lookup-target" },
            organizationId: observed?.metadata.organizationId,
            apiUrl: observed?.status.apiUrl,
          });

          yield* stack.destroy();
          const after = yield* observe(sandboxId);
          expect(after?.metadata.id).toBe(sandboxId);
          expect(isGone(after)).toBe(false);
        }).pipe(Effect.ensuring(Effect.ignore(limrun.deleteMacosInstance({ id: sandboxId }))));
        yield* expectGone(sandboxId);
      }),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "change labels and role in place, leaving a neighbouring label untouched",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const program = (labels: Record<string, string>, permissions: string[]) =>
          Effect.gen(function* () {
            return yield* Limrun.Sandbox("Labelled", {
              ...lifetime,
              labels,
              role: { permissions },
            });
          });

        const box = yield* stack.deploy(
          program({ purpose: "lifecycle", keep: "yes", drop: "me" }, []),
        );
        const updated = yield* stack.deploy(
          program({ purpose: "updated", keep: "yes" }, ["asset:*:read"]),
        );
        expect(updated.sandboxId).toBe(box.sandboxId);
        expect(updated.labels).toEqual({ purpose: "updated", keep: "yes" });
        const generation = (yield* observe(box.sandboxId))?.metadata.labels?.["alchemy.instance"];

        const observed = yield* observe(box.sandboxId);
        expect(observed?.status.state).toBe("ready");
        expect(observed?.metadata.labels?.purpose).toBe("updated");
        expect(observed?.metadata.labels?.keep).toBe("yes");
        expect(observed?.metadata.labels?.drop).toBeUndefined();
        expect(observed?.metadata.labels?.["alchemy.id"]).toBe("Labelled");
        expect(observed?.metadata.labels?.["alchemy.instance"]).toBe(generation);
        expect(observed?.spec.role?.permissions).toEqual(["asset:*:read"]);

        yield* stack.destroy();
        yield* expectGone(box.sandboxId);
      }),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "a new inactivity timeout, display name or size replaces the sandbox",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const program = (
          inactivityTimeout: Duration.Input,
          renamed?: { displayName: string; size: Limrun.SandboxSize },
        ) =>
          Effect.gen(function* () {
            return yield* Limrun.Sandbox("Replaced", {
              ...lifetime,
              inactivityTimeout,
              ...renamed,
            });
          });

        const box = yield* stack.deploy(program("3 minutes"));
        const generation = (yield* observe(box.sandboxId))?.metadata.labels?.["alchemy.instance"];
        expect(generation).toBeDefined();
        const replaced = yield* stack.deploy(program("4 minutes"));
        expect(replaced.sandboxId).not.toBe(box.sandboxId);
        const replacedGeneration = (yield* observe(replaced.sandboxId))?.metadata.labels?.[
          "alchemy.instance"
        ];
        expect(replacedGeneration).toBeDefined();
        expect(replacedGeneration).not.toBe(generation);
        expect(replaced.inactivityTimeout).toBe("4m0s");
        yield* expectGone(box.sandboxId);
        expect((yield* observe(replaced.sandboxId))?.status.state).toBe("ready");

        const resized = yield* stack.deploy(
          program("4 minutes", { displayName: "alchemy-resized", size: "4c15g" }),
        );
        expect(resized.sandboxId).not.toBe(replaced.sandboxId);
        expect(resized.displayName).toBe("alchemy-resized");
        expect(resized.size).toBe("4c15g");
        yield* expectGone(replaced.sandboxId);
        const observedResized = yield* observe(resized.sandboxId);
        expect(observedResized?.status.state).toBe("ready");
        expect(observedResized?.metadata.displayName).toBe("alchemy-resized");
        expect(yield* guestHardware(resized.sandboxId)).toEqual({ cpus: 4, memoryGiB: 15 });

        yield* stack.destroy();
        yield* expectGone(resized.sandboxId);
      }),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "an unchanged redeploy recreates a sandbox Limrun ended, and dependents see the new id",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const program = Effect.gen(function* () {
          const box = yield* Limrun.Sandbox("Recreated", lifetime);
          const dependent = yield* Limrun.Sandbox("Dependent", {
            ...lifetime,
            labels: { upstream: box.sandboxId },
          });
          return { box, dependent };
        });

        const first = yield* stack.deploy(program);
        expect(first.dependent.labels.upstream).toBe(first.box.sandboxId);
        yield* endOutOfBand(first.box.sandboxId);

        const plan = yield* stack.plan(program);
        expect(plan.resources.Recreated.action).toBe("update");

        const second = yield* stack.deploy(program);
        expect(second.box.sandboxId).not.toBe(first.box.sandboxId);
        expect((yield* observe(second.box.sandboxId))?.status.state).toBe("ready");
        expect(second.dependent.sandboxId).toBe(first.dependent.sandboxId);
        expect(second.dependent.labels.upstream).toBe(second.box.sandboxId);
        expect((yield* observe(second.dependent.sandboxId))?.metadata.labels?.upstream).toBe(
          second.box.sandboxId,
        );

        yield* stack.destroy();
        yield* expectGone(second.box.sandboxId);
        yield* expectGone(second.dependent.sandboxId);
      }),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "a sandbox with a snapshot comes back with its disk after Limrun ends it",
    (stack) =>
      Effect.gen(function* () {
        const key = snapshotKeyOf(stack.stage, "Resumable");
        yield* stack.destroy();
        yield* deleteSnapshotAssets(key);

        const program = (snapshotKey: string, labels: Record<string, string> = {}) =>
          Effect.gen(function* () {
            return yield* Limrun.Sandbox("Resumable", {
              ...lifetime,
              labels,
              role: snapshotRole(key),
              snapshot: { key: snapshotKey },
            });
          });

        const first = yield* stack.deploy(program(key));
        const fresh = yield* onGuest(first.sandboxId, macos.getSnapshotStatus({}));
        expect(fresh.restore.phase).toBe("skipped");
        expect(fresh.restore.reason).toBe("no_match");
        yield* onGuest(
          first.sandboxId,
          macos.putFile({
            path: "~/alchemy-marker.txt",
            body: new TextEncoder().encode("resumed"),
          }),
        );

        const rekeyed = yield* stack.plan(program(`${key}-next`));
        expect(rekeyed.resources.Resumable.action).toBe("replace");

        yield* limrun.deleteMacosInstance({ id: first.sandboxId });
        yield* expectGone(first.sandboxId);
        yield* expectSavedFrom(key, first.sandboxId);

        const ended = yield* stack.plan(program(key));
        expect(ended.resources.Resumable.action).toBe("replace");

        const resumed = yield* stack.deploy(program(key));
        expect(resumed.sandboxId).not.toBe(first.sandboxId);
        expect(yield* readGuestText(resumed.sandboxId, "~/alchemy-marker.txt")).toBe("resumed");
        const restored = yield* onGuest(resumed.sandboxId, macos.getSnapshotStatus({}));
        expect(restored.restore.phase).toBe("restored");
        expect(restored.restore.matchKind).toBe("exact_hit");

        const relabelled = yield* stack.deploy(program(key, { purpose: "resume" }));
        expect(relabelled.sandboxId).toBe(resumed.sandboxId);
        expect(relabelled.labels).toEqual({ purpose: "resume" });
        const unchanged = yield* onGuest(resumed.sandboxId, macos.getSnapshotStatus({}));
        expect(unchanged.restore).toEqual(restored.restore);

        yield* stack.destroy();
        yield* expectGone(resumed.sandboxId);
        yield* expectSavedFrom(key, resumed.sandboxId);
        yield* deleteSnapshotAssets(key);
        yield* expectNoSnapshotAssets(key);
      }).pipe(
        Effect.ensuring(
          stack
            .destroy()
            .pipe(
              Effect.andThen(deleteSnapshotAssets(snapshotKeyOf(stack.stage, "Resumable"))),
              Effect.ignore,
            ),
        ),
      ),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "a role that can't save the snapshot fails before any sandbox is created",
    (stack) =>
      Effect.gen(function* () {
        const key = snapshotKeyOf(stack.stage, "Unpermitted");
        yield* stack.destroy();

        const deployWith = (permissions: string[]) =>
          stack
            .deploy(
              Effect.gen(function* () {
                return yield* Limrun.Sandbox("Unpermitted", {
                  ...lifetime,
                  role: { permissions },
                  snapshot: { key },
                });
              }),
            )
            .pipe(Effect.flip);

        const readOnly = yield* deployWith([`asset:name/${key}*:read`]);
        expect(readOnly).toBeInstanceOf(Limrun.SnapshotPermissionsMissing);
        expect(readOnly).toMatchObject({
          key,
          missing: ["create", "upload", "update"].map((verb) => `asset:name/${key}:${verb}`),
        });
        expect(yield* liveInstancesOf("Unpermitted", stack.stage)).toEqual([]);

        const none = yield* deployWith([]);
        expect(none).toBeInstanceOf(Limrun.SnapshotPermissionsMissing);
        expect(none).toMatchObject({
          missing: ["read", "create", "upload", "update"].map(
            (verb) => `asset:name/${key}:${verb}`,
          ),
        });
        expect(yield* liveInstancesOf("Unpermitted", stack.stage)).toEqual([]);

        yield* stack.destroy();
        yield* expectNoSnapshotAssets(key);
      }),
    { tags, timeout: 120_000 },
  );
});
