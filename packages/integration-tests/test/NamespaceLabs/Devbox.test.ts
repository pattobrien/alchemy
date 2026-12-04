import * as NamespaceLabs from "@alchemy.run/namespacelabs";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { runCommandSync } from "@distilled.cloud/namespacelabs/unstable/compute_command";
import {
  activate,
  create,
  expire,
  fetch,
  type DevBox,
  type ServiceSpec,
} from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import { adopt } from "alchemy/AdoptPolicy";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: NamespaceLabs.providers() });

const SHAPE = { virtualCpu: 2, memoryMegabytes: 4096, machineArch: "amd64", os: "linux" };

const physical = (kind: string, stage: string) =>
  `alchemy-it-${kind}-${stage}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .slice(0, 63)
    .replace(/-+$/, "");

const byId = (id: string) =>
  fetch({ id }).pipe(
    Effect.map((response) => response.devbox),
    Effect.catchTag("DevboxNotFound", () => Effect.succeed(undefined)),
  );

const byName = (name: string) =>
  fetch({ name }).pipe(
    Effect.map((response) => response.devbox),
    Effect.catchTag("DevboxNotFound", () => Effect.succeed(undefined)),
  );

const returned = (response: { devbox?: DevBox }) =>
  response.devbox === undefined
    ? Effect.die(new Error("Namespace returned no devbox"))
    : Effect.succeed(response.devbox);

const presence = (name: string) =>
  fetch({ name }).pipe(
    Effect.map((response) =>
      response.devbox === undefined || response.devbox.destroyedAt !== undefined
        ? "expired"
        : "live",
    ),
    Effect.catchTag("DevboxNotFound", (error) => Effect.succeed(error._tag)),
  );

const ownership = (stack: { name: string; stage: string }, id: string) => [
  { name: "alchemy.stack", value: stack.name },
  { name: "alchemy.stage", value: stack.stage },
  { name: "alchemy.id", value: id },
];

const crash = (
  stack: { name: string; stage: string; state: Layer.Layer<State.State> },
  fqn: string,
) =>
  Effect.gen(function* () {
    const state = yield* yield* State.State;
    const at = { stack: stack.name, stage: stack.stage, fqn };
    const row = yield* state.get(at);
    if (!State.isResourceState(row) || row.status !== "created") {
      return yield* Effect.die(new Error(`no created state row for ${fqn}`));
    }
    const { attr, ...rest } = row;
    expect(attr).toBeDefined();
    yield* state.set({ ...at, value: { ...rest, status: "creating" as const } });
  }).pipe(Effect.provide(stack.state));

const RESTRICTED = { accessLevel: "ACCESS_LEVEL_RESTRICTED" } as const;

const DEVBOXES = "namespacelabs:devboxes";

const expired = (devbox: { destroyedAt?: string } | undefined) =>
  devbox === undefined || devbox.destroyedAt !== undefined;

const allNoop = (plan: { resources: Record<string, { action: string }> }) =>
  Object.values(plan.resources).every((node) => node.action === "noop");

const service = (name: string, marker: string): ServiceSpec => ({
  name,
  command: { executable: "/bin/sh", args: ["-c", `exec sleep ${marker}`] },
});

const running = (instanceId: string) =>
  runCommandSync({
    instanceId,
    targetContainerName: "devbox",
    command: { command: ["/bin/sh", "-c", "ps -eo args | grep '^sleep ' | sort"] },
  }).pipe(
    Effect.map((result) => Buffer.from(result.stdout, "base64").toString("utf8")),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (stdout) => stdout.includes("sleep 3601") && stdout.includes("sleep 3602"),
      times: 20,
    }),
  );

describe.sequential("NamespaceLabs.Devbox", { tags: ["live", "provider:namespacelabs"] }, () => {
  test.provider(
    "creates devboxes directly and from a blueprint, updates in place, plans noop and expires them",
    (stack) =>
      Effect.gen(function* () {
        const blueprintName = physical("devbox-blueprint", stack.stage);
        const devboxes = (busy: string, volumeSizeGb: number) =>
          Effect.gen(function* () {
            const box = yield* NamespaceLabs.Devbox("Box", {
              imageName: "builtin:default",
              shape: SHAPE,
              volumeSizeGb,
              busyEnsureMinimumDuration: busy,
              purpose: "alchemy integration test",
              labels: { team: "platform" },
            });
            const blueprint = yield* NamespaceLabs.DevboxBlueprint("Blueprint", {
              name: blueprintName,
              instance: { shape: SHAPE, linux: { imageName: "builtin:default" } },
              volumeSizeGb: 10,
              accessMode: "USER_PRIVATE",
            });
            const fromBlueprint = yield* NamespaceLabs.Devbox("FromBlueprint", {
              blueprint: blueprint.id,
              purpose: "alchemy integration test (blueprint)",
            });
            return {
              id: box.id,
              busy: box.busyEnsureMinimumDuration,
              volumeSizeGb: box.volumeSizeGb,
              labels: box.labels,
              fromBlueprintId: fromBlueprint.id,
              fromBlueprintShape: fromBlueprint.shape,
            };
          });

        yield* stack.destroy();

        const v1 = yield* stack.deploy(devboxes("300s", 10));
        expect(v1.busy).toBe("300s");
        expect(v1.volumeSizeGb).toBe(10);
        expect(v1.labels).toEqual({ team: "platform" });
        expect(v1.fromBlueprintShape?.virtualCpu).toBe(2);
        const created = yield* byId(v1.id);
        expect(created?.id).toBe(v1.id);
        expect(created?.labels.some((label) => label.name === "alchemy.stack")).toBe(true);

        expect(allNoop(yield* stack.plan(devboxes("300s", 10)))).toBe(true);

        const v2 = yield* stack.deploy(devboxes("600s", 20));
        expect(v2.id).toBe(v1.id);
        expect(v2.busy).toBe("600s");
        expect(v2.volumeSizeGb).toBe(20);
        expect(v2.fromBlueprintId).toBe(v1.fromBlueprintId);
        const updated = yield* byId(v1.id);
        expect(updated?.busyEnsureMinimumDuration).toBe("600s");

        yield* stack.destroy();
        expect(expired(yield* byId(v1.id))).toBe(true);
        expect(expired(yield* byId(v1.fromBlueprintId))).toBe(true);
      }),
    { timeout: 30_000, exclusive: DEVBOXES },
  );

  test.provider(
    "replaces a devbox with an explicit name by deleting it first",
    (stack) =>
      Effect.gen(function* () {
        const name = physical("named", stack.stage);
        const named = (purpose: string) =>
          NamespaceLabs.Devbox("Named", {
            name,
            imageName: "builtin:default",
            shape: SHAPE,
            purpose,
          });

        yield* stack.destroy();

        const v1 = yield* stack.deploy(named("first"));
        const v2 = yield* stack.deploy(named("second"));
        expect(v2.id).not.toBe(v1.id);
        const live = yield* byName(name);
        expect(live?.id).toBe(v2.id);
        expect(live?.destroyedAt).toBeUndefined();
        expect(live?.documentedPurpose).toBe("second");
        expect(expired(yield* byId(v1.id))).toBe(true);

        yield* stack.destroy();
        expect(expired(yield* byId(v2.id))).toBe(true);
      }),
    { timeout: 30_000, exclusive: DEVBOXES },
  );

  test.provider(
    "rejects a devbox from a blueprint with props the blueprint supplies on its first deploy",
    (stack) =>
      Effect.gen(function* () {
        const blueprintName = physical("conflict-blueprint", stack.stage);
        const conflicting = Effect.gen(function* () {
          const blueprint = yield* NamespaceLabs.DevboxBlueprint("Blueprint", {
            name: blueprintName,
            instance: { shape: SHAPE, linux: { imageName: "builtin:default" } },
            accessMode: "USER_PRIVATE",
          });
          const box = yield* NamespaceLabs.Devbox("Conflicting", {
            blueprint: blueprint.id,
            shape: SHAPE,
          });
          return { id: box.id };
        });

        yield* stack.destroy();

        const error = yield* stack.deploy(conflicting).pipe(Effect.flip);
        expect(error._tag).toBe("NamespaceLabs.DevboxBlueprintConflict");

        yield* stack.destroy();
      }),
    { timeout: 30_000, exclusive: DEVBOXES },
  );

  test.provider(
    "recovers a devbox it created before state was written, and replaces an adopted foreign devbox whose replace-only props differ",
    (stack) =>
      Effect.gen(function* () {
        const name = physical("adopt", stack.stage);
        const ours = (busy: string) =>
          NamespaceLabs.Devbox("Adopted", {
            name,
            imageName: "builtin:default",
            shape: SHAPE,
            purpose: "ours",
            busyEnsureMinimumDuration: busy,
          });

        yield* Effect.addFinalizer(() => expire({ name }).pipe(Effect.ignore));
        yield* stack.destroy();

        const orphan = yield* create({
          name,
          imageName: "builtin:default",
          instanceShape: SHAPE,
          documentedPurpose: "ours",
          busyEnsureMinimumDuration: "300s",
          labels: [
            { name: "alchemy.stack", value: stack.name },
            { name: "alchemy.stage", value: stack.stage },
            { name: "alchemy.id", value: "Adopted" },
          ],
        }).pipe(Effect.flatMap(returned));
        const recovered = yield* stack.deploy(ours("600s"));
        expect(recovered.id).toBe(orphan.id);
        expect((yield* byId(recovered.id))?.busyEnsureMinimumDuration).toBe("600s");

        yield* stack.destroy();
        expect(expired(yield* byId(recovered.id))).toBe(true);

        const foreign = yield* create({
          name,
          imageName: "builtin:default",
          instanceShape: SHAPE,
          documentedPurpose: "foreign",
        }).pipe(Effect.flatMap(returned));
        const refused = yield* stack.deploy(ours("600s")).pipe(Effect.flip);
        expect(refused._tag).toBe("OwnedBySomeoneElse");

        const adopted = yield* stack.deploy(ours("600s").pipe(adopt(true)));
        const live = yield* byName(name);
        expect(live?.id).toBe(adopted.id);
        expect(live?.documentedPurpose).toBe("ours");
        expect(live?.labels.some((label) => label.name === "alchemy.stack")).toBe(true);
        expect(expired(yield* byId(foreign.id))).toBe(true);

        yield* stack.destroy();
        expect(expired(yield* byId(adopted.id))).toBe(true);
      }),
    { timeout: 30_000, exclusive: DEVBOXES },
  );

  test.provider(
    "sends the workload token and binding services at create, and refuses a service the devbox was not created with",
    (stack) =>
      Effect.gen(function* () {
        const bound = (agentServices: ServiceSpec[]) =>
          Effect.gen(function* () {
            const box = yield* NamespaceLabs.Devbox("Bound", {
              imageName: "builtin:default",
              shape: SHAPE,
              services: [service("prop", "3601")],
            });
            yield* box.bind`Agent`({
              services: agentServices,
              workloadToken: RESTRICTED,
            });
            return { id: box.id, name: box.name, services: box.services };
          });

        yield* stack.destroy();

        const v1 = yield* stack.deploy(bound([service("agent", "3602"), service("prop", "3601")]));
        expect(v1.services).toEqual([service("prop", "3601"), service("agent", "3602")]);
        const live = yield* byId(v1.id);
        expect(live?.workloadToken?.accessLevel).toBe("ACCESS_LEVEL_RESTRICTED");
        const activated = yield* activate({ name: v1.name, waitForReadiness: true });
        const processes = yield* running(activated.instanceId);
        expect(processes).toContain("sleep 3601");
        expect(processes).toContain("sleep 3602");

        const conflict = yield* stack.deploy(bound([service("prop", "3603")])).pipe(Effect.flip);
        expect(conflict._tag).toBe("NamespaceLabs.DevboxServiceConflict");

        const missing = yield* stack
          .deploy(bound([service("agent", "3602"), service("extra", "3604")]))
          .pipe(Effect.flip);
        expect(missing._tag).toBe("NamespaceLabs.DevboxReplaceRequired");

        yield* stack.destroy();
        expect(expired(yield* byId(v1.id))).toBe(true);
      }),
    { timeout: 30_000, exclusive: DEVBOXES },
  );
  test.provider(
    "refuses a blueprint devbox whose bindings need what the blueprint lacks, before creating it",
    (stack) =>
      Effect.gen(function* () {
        const name = physical("unsatisfied", stack.stage);
        const blueprintName = physical("unsatisfied-blueprint", stack.stage);
        const box = (binding: NamespaceLabs.DevboxBindingContract) =>
          Effect.gen(function* () {
            const blueprint = yield* NamespaceLabs.DevboxBlueprint("Blueprint", {
              name: blueprintName,
              instance: { shape: SHAPE, linux: { imageName: "builtin:default" } },
              accessMode: "USER_PRIVATE",
              services: [service("base", "3601")],
            });
            const devbox = yield* NamespaceLabs.Devbox("Unsatisfied", {
              name,
              blueprint: blueprint.id,
            });
            yield* devbox.bind`Agent`(binding);
            return { id: devbox.id };
          });

        yield* Effect.addFinalizer(() => expire({ name }).pipe(Effect.ignore));
        yield* stack.destroy();

        const lacksService = yield* stack
          .deploy(box({ services: [service("agent", "3602")] }))
          .pipe(Effect.flip);
        expect(lacksService._tag).toBe("NamespaceLabs.DevboxBlueprintMissingBinding");
        expect(yield* presence(name)).toBe("DevboxNotFound");

        const lacksToken = yield* stack
          .deploy(box({ workloadToken: RESTRICTED }))
          .pipe(Effect.flip);
        expect(lacksToken._tag).toBe("NamespaceLabs.DevboxBlueprintMissingBinding");
        expect(yield* presence(name)).toBe("DevboxNotFound");

        yield* stack.destroy();
      }),
    { timeout: 30_000, exclusive: DEVBOXES },
  );

  test.provider(
    "updates a devbox without a services label in place, and refuses it only when a binding needs a service it cannot confirm",
    (stack) =>
      Effect.gen(function* () {
        const name = physical("unlabelled", stack.stage);
        const box = (busy: string, agent?: ServiceSpec[]) =>
          Effect.gen(function* () {
            const devbox = yield* NamespaceLabs.Devbox("Unlabelled", {
              name,
              imageName: "builtin:default",
              shape: SHAPE,
              services: [service("prop", "3601")],
              busyEnsureMinimumDuration: busy,
            });
            if (agent !== undefined) yield* devbox.bind`Agent`({ services: agent });
            return { id: devbox.id };
          });

        yield* Effect.addFinalizer(() => expire({ name }).pipe(Effect.ignore));
        yield* stack.destroy();

        const legacy = yield* create({
          name,
          imageName: "builtin:default",
          instanceShape: SHAPE,
          busyEnsureMinimumDuration: "300s",
          services: [service("prop", "3601")],
          labels: ownership(stack, "Unlabelled"),
        }).pipe(Effect.flatMap(returned));
        expect(legacy.labels.some((label) => label.name === "alchemy.services")).toBe(false);

        const updated = yield* stack.deploy(box("600s"));
        expect(updated.id).toBe(legacy.id);
        expect((yield* byId(legacy.id))?.busyEnsureMinimumDuration).toBe("600s");

        const refused = yield* stack
          .deploy(box("600s", [service("agent", "3602")]))
          .pipe(Effect.flip);
        expect(refused._tag).toBe("NamespaceLabs.DevboxReplaceRequired");
        expect((yield* byId(legacy.id))?.destroyedAt).toBeUndefined();

        yield* stack.destroy();
        expect(expired(yield* byId(legacy.id))).toBe(true);
      }),
    { timeout: 30_000, exclusive: DEVBOXES },
  );

  test.provider(
    "rejects a user label in Alchemy's label namespace before creating or planning",
    (stack) =>
      Effect.gen(function* () {
        const name = physical("reserved-label", stack.stage);
        const box = (labels: Record<string, string>) =>
          NamespaceLabs.Devbox("Reserved", {
            name,
            imageName: "builtin:default",
            shape: SHAPE,
            labels,
          });

        yield* Effect.addFinalizer(() => expire({ name }).pipe(Effect.ignore));
        yield* stack.destroy();

        const created = yield* stack.deploy(box({ "alchemy.services": "mine" })).pipe(Effect.flip);
        expect(created._tag).toBe("NamespaceLabs.DevboxReservedLabel");
        expect(yield* presence(name)).toBe("DevboxNotFound");

        const v1 = yield* stack.deploy(box({ team: "platform" }));
        const planned = yield* stack.plan(box({ "alchemy::stage": "prod" })).pipe(Effect.flip);
        expect(planned._tag).toBe("NamespaceLabs.DevboxReservedLabel");
        expect((yield* byId(v1.id))?.destroyedAt).toBeUndefined();

        yield* stack.destroy();
        expect(expired(yield* byId(v1.id))).toBe(true);
      }),
    { timeout: 30_000, exclusive: DEVBOXES },
  );

  test.provider(
    "continues after a create race only onto a devbox it owns",
    (stack) =>
      Effect.gen(function* () {
        const name = physical("race", stack.stage);
        const box = (busy: string) =>
          NamespaceLabs.Devbox("Race", {
            name,
            imageName: "builtin:default",
            shape: SHAPE,
            busyEnsureMinimumDuration: busy,
          });

        yield* Effect.addFinalizer(() => expire({ name }).pipe(Effect.ignore));
        yield* stack.destroy();

        yield* stack.deploy(box("300s"));
        yield* expire({ name });
        const ours = yield* create({
          name,
          imageName: "builtin:default",
          instanceShape: SHAPE,
          busyEnsureMinimumDuration: "300s",
          labels: ownership(stack, "Race"),
        }).pipe(Effect.flatMap(returned));
        const continued = yield* stack.deploy(box("600s"));
        expect(continued.id).toBe(ours.id);
        expect((yield* byId(ours.id))?.busyEnsureMinimumDuration).toBe("600s");

        yield* expire({ name });
        const foreign = yield* create({
          name,
          imageName: "builtin:default",
          instanceShape: SHAPE,
          busyEnsureMinimumDuration: "300s",
        }).pipe(Effect.flatMap(returned));
        const refused = yield* stack.deploy(box("900s")).pipe(Effect.flip);
        expect(refused._tag).toBe("OwnedBySomeoneElse");
        expect((yield* byId(foreign.id))?.busyEnsureMinimumDuration).toBe("300s");

        yield* stack.destroy();
        expect(expired(yield* byId(foreign.id))).toBe(false);
      }),
    { timeout: 30_000, exclusive: DEVBOXES },
  );

  test.provider(
    "stamps the services label, recovers the services from it after a crash, and refuses a workload token the devbox was not created with",
    (stack) =>
      Effect.gen(function* () {
        const name = physical("stamped", stack.stage);
        const box = (busy: string, binding: NamespaceLabs.DevboxBindingContract) =>
          Effect.gen(function* () {
            const devbox = yield* NamespaceLabs.Devbox("Stamped", {
              name,
              imageName: "builtin:default",
              shape: SHAPE,
              services: [service("prop", "3601")],
              busyEnsureMinimumDuration: busy,
            });
            yield* devbox.bind`Agent`(binding);
            return { id: devbox.id, services: devbox.services };
          });
        const agent = { services: [service("agent", "3602")] };

        yield* Effect.addFinalizer(() => expire({ name }).pipe(Effect.ignore));
        yield* stack.destroy();

        const v1 = yield* stack.deploy(box("300s", agent));
        const stamped = (yield* byId(v1.id))?.labels.find(
          (label) => label.name === "alchemy.services",
        );
        expect(stamped?.value).toMatch(/^[0-9a-f]{64}$/);

        yield* crash(stack, "Stamped");
        const recovered = yield* stack.deploy(box("600s", agent));
        expect(recovered.id).toBe(v1.id);
        expect(recovered.services).toEqual([service("prop", "3601"), service("agent", "3602")]);
        expect((yield* byId(v1.id))?.busyEnsureMinimumDuration).toBe("600s");

        const token = yield* stack
          .deploy(box("600s", { ...agent, workloadToken: RESTRICTED }))
          .pipe(Effect.flip);
        expect(token._tag).toBe("NamespaceLabs.DevboxReplaceRequired");
        expect(token.message).toContain("workload token");

        yield* stack.destroy();
        expect(expired(yield* byId(v1.id))).toBe(true);
      }),
    { timeout: 30_000, exclusive: DEVBOXES },
  );
});
