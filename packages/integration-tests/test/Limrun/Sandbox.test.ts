import * as Limrun from "@alchemy.run/limrun";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as limrun from "@distilled.cloud/limrun/limrun";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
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
    "a new inactivity timeout replaces the sandbox",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const program = (inactivityTimeout: Duration.Input) =>
          Effect.gen(function* () {
            return yield* Limrun.Sandbox("Replaced", { ...lifetime, inactivityTimeout });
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

        yield* stack.destroy();
        yield* expectGone(replaced.sandboxId);
      }),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "a sandbox Limrun ended is replaced on an unchanged redeploy, and dependents see the new id",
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
        yield* limrun.deleteMacosInstance({ id: first.box.sandboxId });
        yield* expectGone(first.box.sandboxId);

        const plan = yield* stack.plan(program);
        expect(plan.resources.Recreated.action).toBe("replace");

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
});
