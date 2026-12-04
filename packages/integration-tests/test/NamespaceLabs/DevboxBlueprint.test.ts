import * as NamespaceLabs from "@alchemy.run/namespacelabs";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import {
  createBlueprint,
  expireBlueprint,
  fetchBlueprint,
  type DevboxBlueprint,
  type ServiceSpec,
  type WorkloadTokenSpec,
} from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: NamespaceLabs.providers() });

const SHAPE = { virtualCpu: 2, memoryMegabytes: 4096, machineArch: "amd64", os: "linux" };

const physical = (kind: string, stage: string) =>
  `alchemy-it-${kind}-${stage}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .slice(0, 63)
    .replace(/-+$/, "");

const live = (name: string) =>
  fetchBlueprint({ name }).pipe(
    Effect.map((response) => response.blueprint),
    Effect.catchTag("BlueprintNotFound", () => Effect.succeed(undefined)),
  );

const returned = (response: { blueprint?: DevboxBlueprint }) =>
  response.blueprint === undefined
    ? Effect.die(new Error("Namespace returned no blueprint"))
    : Effect.succeed(response.blueprint);

const allNoop = (plan: { resources: Record<string, { action: string }> }) =>
  Object.values(plan.resources).every((node) => node.action === "noop");

const accessLevel = (spec: { workloadToken?: WorkloadTokenSpec } | undefined) =>
  spec?.workloadToken?.accessLevel === "ACCESS_LEVEL_UNSPECIFIED"
    ? undefined
    : spec?.workloadToken?.accessLevel;

const service = (name: string, marker: string): ServiceSpec => ({
  name,
  command: { executable: "/bin/sh", args: ["-c", `exec sleep ${marker}`] },
});

const serviceNames = (blueprint: DevboxBlueprint | undefined) =>
  blueprint?.spec?.services?.map((entry) => `${entry.name} ${entry.command?.args?.join(" ")}`);

const blank = (value: string | undefined) => value === undefined || value === "";

const RESTRICTED = { accessLevel: "ACCESS_LEVEL_RESTRICTED" } as const;
const PERMISSIVE = { accessLevel: "ACCESS_LEVEL_PERMISSIVE" } as const;

describe.sequential(
  "NamespaceLabs.DevboxBlueprint",
  { tags: ["live", "provider:namespacelabs"] },
  () => {
    test.provider(
      "creates a devbox blueprint, updates it in place, plans noop and expires it",
      (stack) =>
        Effect.gen(function* () {
          const name = physical("blueprint", stack.stage);
          const blueprint = (description: string, volumeSizeGb: number) =>
            Effect.gen(function* () {
              const created = yield* NamespaceLabs.DevboxBlueprint("Blueprint", {
                name,
                description,
                instance: { shape: SHAPE, linux: { imageName: "builtin:default" } },
                volumeSizeGb,
                accessMode: "USER_PRIVATE",
                busyEnsureMinimumDuration: "300s",
              });
              return {
                id: created.id,
                description: created.description,
                volumeSizeGb: created.volumeSizeGb,
                version: created.version,
              };
            });

          yield* stack.destroy();

          const v1 = yield* stack.deploy(blueprint("alchemy integration test", 10));
          expect(v1.volumeSizeGb).toBe(10);
          expect((yield* live(name))?.id).toBe(v1.id);

          expect(allNoop(yield* stack.plan(blueprint("alchemy integration test", 10)))).toBe(true);

          const v2 = yield* stack.deploy(blueprint("alchemy integration test, updated", 20));
          expect(v2.id).toBe(v1.id);
          expect(v2.description).toBe("alchemy integration test, updated");
          expect((yield* live(name))?.spec?.volumeSizeGb).toBe("20");

          yield* stack.destroy();
          expect(yield* live(name)).toBeUndefined();
        }),
      { timeout: 30_000 },
    );

    test.provider(
      "sets and clears the workload token, and keeps the busy duration when the prop is omitted on later deploys",
      (stack) =>
        Effect.gen(function* () {
          const name = physical("workload-token", stack.stage);
          const blueprint = (
            description: string,
            workloadToken?: WorkloadTokenSpec,
            busyEnsureMinimumDuration?: string,
          ) =>
            NamespaceLabs.DevboxBlueprint("Blueprint", {
              name,
              description,
              instance: { shape: SHAPE, linux: { imageName: "builtin:default" } },
              accessMode: "USER_PRIVATE",
              busyEnsureMinimumDuration,
              workloadToken,
            });

          yield* stack.destroy();

          const v1 = yield* stack.deploy(blueprint("restricted", RESTRICTED, "900s"));
          expect(accessLevel((yield* live(name))?.spec)).toBe("ACCESS_LEVEL_RESTRICTED");
          expect((yield* live(name))?.spec?.busyEnsureMinimumDuration).toBe("900s");

          yield* stack.deploy(blueprint("restricted, renamed", RESTRICTED));
          const renamed = yield* live(name);
          expect(renamed?.spec?.description).toBe("restricted, renamed");
          expect(accessLevel(renamed?.spec)).toBe("ACCESS_LEVEL_RESTRICTED");
          expect(renamed?.spec?.busyEnsureMinimumDuration).toBe("900s");

          yield* stack.deploy(blueprint("cleared"));
          const cleared = yield* live(name);
          expect(cleared?.id).toBe(v1.id);
          expect(accessLevel(cleared?.spec)).toBeUndefined();
          expect(cleared?.spec?.busyEnsureMinimumDuration).toBe("900s");

          yield* stack.destroy();
          expect(yield* live(name)).toBeUndefined();
        }),
      { timeout: 30_000 },
    );

    test.provider(
      "merges binding services and workload token into the blueprint and updates it in place when they change",
      (stack) =>
        Effect.gen(function* () {
          const name = physical("bound", stack.stage);
          const bound = (
            agentServices: ServiceSpec[] | undefined,
            workloadToken?: WorkloadTokenSpec,
          ) =>
            Effect.gen(function* () {
              const blueprint = yield* NamespaceLabs.DevboxBlueprint("Blueprint", {
                name,
                instance: { shape: SHAPE, linux: { imageName: "builtin:default" } },
                accessMode: "USER_PRIVATE",
                services: [service("prop", "3601")],
                workloadToken,
              });
              if (agentServices !== undefined) {
                yield* blueprint.bind`Agent`({
                  services: agentServices,
                  workloadToken: RESTRICTED,
                });
              }
              return { id: blueprint.id, services: blueprint.services };
            });

          yield* stack.destroy();

          const v1 = yield* stack.deploy(
            bound([service("agent", "3602"), service("prop", "3601")]),
          );
          const first = yield* live(name);
          expect(serviceNames(first)).toEqual([
            "prop -c exec sleep 3601",
            "agent -c exec sleep 3602",
          ]);
          expect(accessLevel(first?.spec)).toBe("ACCESS_LEVEL_RESTRICTED");

          const v2 = yield* stack.deploy(bound([service("agent", "3603")]));
          expect(v2.id).toBe(v1.id);
          expect(serviceNames(yield* live(name))).toEqual([
            "prop -c exec sleep 3601",
            "agent -c exec sleep 3603",
          ]);

          const conflict = yield* stack.deploy(bound([service("prop", "3604")])).pipe(Effect.flip);
          expect(conflict._tag).toBe("NamespaceLabs.DevboxServiceConflict");

          yield* stack.deploy(bound([service("agent", "3603")], PERMISSIVE));
          expect(accessLevel((yield* live(name))?.spec)).toBe("ACCESS_LEVEL_PERMISSIVE");

          yield* stack.deploy(bound(undefined));
          const unbound = yield* live(name);
          expect(unbound?.id).toBe(v1.id);
          expect(serviceNames(unbound)).toEqual(["prop -c exec sleep 3601"]);
          expect(accessLevel(unbound?.spec)).toBeUndefined();

          yield* stack.destroy();
          expect(yield* live(name)).toBeUndefined();
        }),
      { timeout: 30_000 },
    );

    test.provider(
      "refuses a foreign blueprint unless adopted, and never takes over or expires one recreated under its name",
      (stack) =>
        Effect.gen(function* () {
          const name = physical("adopt-blueprint", stack.stage);
          const spec = { name, instance: { shape: SHAPE }, accessMode: "USER_PRIVATE" };
          const blueprint = (description: string) =>
            NamespaceLabs.DevboxBlueprint("Blueprint", {
              name,
              description,
              instance: { shape: SHAPE },
              accessMode: "USER_PRIVATE",
            });

          yield* Effect.addFinalizer(() =>
            live(name).pipe(
              Effect.flatMap((left) =>
                left === undefined ? Effect.void : expireBlueprint({ id: left.id }),
              ),
              Effect.ignore,
            ),
          );
          yield* stack.destroy();

          const foreign = yield* createBlueprint({
            spec: { ...spec, description: "foreign" },
          }).pipe(Effect.flatMap(returned));
          const refused = yield* stack.deploy(blueprint("ours")).pipe(Effect.flip);
          expect(refused._tag).toBe("OwnedBySomeoneElse");
          expect((yield* live(name))?.spec?.description).toBe("foreign");

          const adopted = yield* stack.deploy(blueprint("ours").pipe(adopt(true)));
          expect(adopted.id).toBe(foreign.id);
          expect((yield* live(name))?.spec?.description).toBe("ours");

          yield* expireBlueprint({ id: foreign.id });
          const recreated = yield* createBlueprint({
            spec: { ...spec, description: "recreated" },
          }).pipe(Effect.flatMap(returned));
          const refusedAgain = yield* stack.deploy(blueprint("ours, again")).pipe(Effect.flip);
          expect(refusedAgain._tag).toBe("OwnedBySomeoneElse");
          expect((yield* live(name))?.spec?.description).toBe("recreated");

          yield* stack.destroy();
          expect((yield* live(name))?.id).toBe(recreated.id);

          const retaken = yield* stack.deploy(blueprint("ours, again").pipe(adopt(true)));
          expect(retaken.id).toBe(recreated.id);
          expect((yield* live(name))?.spec?.description).toBe("ours, again");

          yield* stack.destroy();
          expect(yield* live(name)).toBeUndefined();
        }),
      { timeout: 30_000 },
    );
    test.provider(
      "clears removed props in the same deploy and then plans noop",
      (stack) =>
        Effect.gen(function* () {
          const name = physical("removed-props", stack.stage);
          const blueprint = (extra: { description?: string; initScript?: string }) =>
            NamespaceLabs.DevboxBlueprint("Blueprint", {
              name,
              instance: { shape: SHAPE, linux: { imageName: "builtin:default" } },
              accessMode: "USER_PRIVATE",
              ...extra,
            });

          yield* stack.destroy();

          const v1 = yield* stack.deploy(
            blueprint({ description: "removable", initScript: "echo removable" }),
          );
          const set = yield* live(name);
          expect(set?.spec?.description).toBe("removable");
          expect(set?.spec?.initScript).toBe("echo removable");

          yield* stack.deploy(blueprint({}));
          const cleared = yield* live(name);
          expect(cleared?.id).toBe(v1.id);
          expect(blank(cleared?.spec?.description)).toBe(true);
          expect(blank(cleared?.spec?.initScript)).toBe(true);

          expect(allNoop(yield* stack.plan(blueprint({})))).toBe(true);

          yield* stack.destroy();
          expect(yield* live(name)).toBeUndefined();
        }),
      { timeout: 30_000 },
    );

    test.provider(
      "holds the strictest workload token any binding asks for",
      (stack) =>
        Effect.gen(function* () {
          const name = physical("strictest", stack.stage);
          const bound = Effect.gen(function* () {
            const blueprint = yield* NamespaceLabs.DevboxBlueprint("Blueprint", {
              name,
              instance: { shape: SHAPE, linux: { imageName: "builtin:default" } },
              accessMode: "USER_PRIVATE",
            });
            yield* blueprint.bind`Lenient`({ workloadToken: PERMISSIVE });
            yield* blueprint.bind`Strict`({ workloadToken: RESTRICTED });
            return { id: blueprint.id };
          });

          yield* stack.destroy();

          yield* stack.deploy(bound);
          expect(accessLevel((yield* live(name))?.spec)).toBe("ACCESS_LEVEL_RESTRICTED");

          yield* stack.destroy();
          expect(yield* live(name)).toBeUndefined();
        }),
      { timeout: 30_000 },
    );
    test.provider(
      "fails as unowned when another create takes the blueprint name first",
      (stack) =>
        Effect.gen(function* () {
          const name = physical("create-race", stack.stage);
          const twin = (id: string) =>
            NamespaceLabs.DevboxBlueprint(id, {
              name,
              description: id,
              instance: { shape: SHAPE },
              accessMode: "USER_PRIVATE",
            });
          const twins = Effect.gen(function* () {
            const first = yield* twin("First");
            const second = yield* twin("Second");
            return { first: first.id, second: second.id };
          });

          yield* Effect.addFinalizer(() =>
            live(name).pipe(
              Effect.flatMap((left) =>
                left === undefined ? Effect.void : expireBlueprint({ id: left.id }),
              ),
              Effect.ignore,
            ),
          );
          yield* stack.destroy();

          const lost = yield* stack.deploy(twins).pipe(Effect.flip);
          expect(lost._tag).toBe("OwnedBySomeoneElse");
          const winner = yield* live(name);
          expect(["First", "Second"]).toContain(winner?.spec?.description);

          yield* stack.destroy();
          expect(yield* live(name)).toBeUndefined();
        }),
      { timeout: 30_000 },
    );
  },
);
