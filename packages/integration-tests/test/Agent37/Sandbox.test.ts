import * as Agent37 from "@alchemy.run/agent37";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sandbox from "@distilled.cloud/agent37/sandbox";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Agent37.providers(),
});

const INSTANCES = "agent37:instances";
const PINNED_BASE = "agent37-base@2026.10.24a";

const observe = (id: string) =>
  sandbox.getInstance({ id }).pipe(
    Effect.map((instance): sandbox.Instance | undefined => instance),
    Effect.catchTag("ResourceNotFound", () => Effect.undefined),
  );

const live = (id: string) =>
  observe(id).pipe(
    Effect.flatMap((instance) =>
      instance === undefined
        ? Effect.die(new Error(`sandbox ${id} is gone`))
        : Effect.succeed(instance),
    ),
  );

const expectGone = (id: string) =>
  observe(id).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (instance) => instance === undefined,
      times: 15,
    }),
    Effect.map((instance) => expect(instance).toBeUndefined()),
  );

const run = (id: string, command: string) =>
  sandbox.execInstance({ id, command }).pipe(Effect.map((result) => result.stdout?.trim()));

const ownership = (stack: { name: string; stage: string }, id: string) => ({
  "alchemy::stack": stack.name,
  "alchemy::stage": stack.stage,
  "alchemy::id": id,
});

const generationOf = (instance: sandbox.Instance) => instance.metadata?.["alchemy::instance"];

const withoutGeneration = (instance: sandbox.Instance) =>
  Object.fromEntries(
    Object.entries(instance.metadata ?? {}).filter(
      ([key, value]) => key !== "alchemy::instance" && value !== null,
    ),
  );

const alchemyKeys = (instance: sandbox.Instance) =>
  Object.fromEntries(
    Object.entries(instance.metadata ?? {}).filter(([key]) => key.startsWith("alchemy::")),
  );

const TargetStack = Alchemy.Stack(
  "Agent37LookupTarget",
  { providers: Agent37.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const box = yield* Agent37.Sandbox("LookupBox", {});
    return { sandboxId: box.sandboxId, name: box.name };
  }),
);

describe(
  "Agent37.Sandbox",
  { tags: ["live", "provider:agent37", "provider:agent37:sandbox"] },
  () => {
    test.provider(
      "creates a sandbox with defaults, plans noop when unchanged, and deletes it",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = Agent37.Sandbox("Box", {});
          const box = yield* stack.deploy(program);

          const created = yield* live(box.sandboxId);
          expect(created.status).toBe("running");
          expect(created.template).toBe("agent37-base");
          expect(created.type).toBe("default");
          expect(created.region).toBe("us");
          expect(created.resources).toEqual({ cpu: 2, memory: 4, disk: 4 });
          expect(created.auto_sleep).toBe(false);
          expect(created.network).toBe("allow-all");
          expect(created.name).toBe(box.name);
          expect(withoutGeneration(created)).toEqual(ownership(stack, "Box"));
          expect(generationOf(created)).toMatch(/^[0-9a-f]{32}$/);
          expect(box.metadata).toEqual({});
          expect(box.url).toBe(created.url);
          expect(box.resources).toEqual({ cpu: 2, memoryGB: 4, diskGB: 4 });
          expect(yield* run(box.sandboxId, "whoami")).toBe("node");

          const plan = yield* stack.plan(program);
          expect(plan.resources.Box.action).toBe("noop");

          yield* stack.destroy();
          yield* expectGone(box.sandboxId);
        }),
      { timeout: 120_000, exclusive: INSTANCES },
    );

    test.provider(
      "updates name, metadata, auto-sleep, network, env and disk in place, leaving neighbours alone",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const box = yield* stack.deploy(
            Agent37.Sandbox("Box", {
              metadata: { team: "a", keep: "yes" },
              env: { GREETING: "hello", OLD: "x" },
              autoDelete: "2 hours",
              monthlyBudget: 1_000,
            }),
          );
          expect(yield* run(box.sandboxId, 'echo "$GREETING:$OLD"')).toBe("hello:x");
          const before = yield* live(box.sandboxId);
          expect(before.auto_delete_seconds).toBe(7_200);
          expect(box.monthlyBudget).toBe(1_000);

          const name = `box-${stack.stage}`.slice(0, 60);
          const updatedProgram = Agent37.Sandbox("Box", {
            name,
            metadata: { team: "b" },
            env: { GREETING: "bonjour" },
            autoSleep: true,
            idleTimeout: "10 minutes",
            network: { allow: ["github.com"] },
            resources: { disk: "6 GB" },
            autoDelete: "2 hours",
            monthlyBudget: 1_000,
          });
          const updated = yield* stack.deploy(updatedProgram);
          expect(updated.sandboxId).toBe(box.sandboxId);

          const after = yield* live(box.sandboxId);
          expect(after.status).toBe("running");
          expect(after.name).toBe(name);
          expect(withoutGeneration(after)).toEqual({ team: "b", ...ownership(stack, "Box") });
          expect(typeof after.metadata?.keep).not.toBe("string");
          expect(alchemyKeys(after)).toEqual(alchemyKeys(before));
          expect(Object.keys(alchemyKeys(before))).toHaveLength(4);
          expect(generationOf(after)).toBe(generationOf(before));
          expect(after.auto_sleep).toBe(true);
          expect(after.idle_timeout_seconds).toBe(600);
          expect(after.network).toEqual({ allow: ["github.com"] });
          expect(after.resources).toEqual({ cpu: 2, memory: 4, disk: 6 });
          expect(after.auto_delete_seconds).toBe(7_200);
          expect(after.template).toBe(before.template);
          expect(after.created).toBe(before.created);
          expect((yield* sandbox.getInstanceBudget({ id: box.sandboxId })).monthly_cap_micros).toBe(
            1_000,
          );
          expect(yield* run(box.sandboxId, 'echo "$GREETING:$OLD"')).toBe("bonjour:");
          expect(updated.metadata).toEqual({ team: "b" });
          expect(updated.resources.diskGB).toBe(6);

          const plan = yield* stack.plan(updatedProgram);
          expect(plan.resources.Box.action).toBe("noop");

          yield* stack.destroy();
          yield* expectGone(box.sandboxId);
        }),
      { timeout: 120_000, exclusive: INSTANCES },
    );

    test.provider(
      "moves to another template in place, keeping the sandbox and its data",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const box = yield* stack.deploy(Agent37.Sandbox("Box", {}));
          yield* run(box.sandboxId, "echo kept > /home/node/marker.txt");

          const moved = yield* stack.deploy(Agent37.Sandbox("Box", { template: PINNED_BASE }));
          expect(moved.sandboxId).toBe(box.sandboxId);
          expect(moved.template).toBe(PINNED_BASE);

          const observed = yield* live(box.sandboxId);
          expect(observed.template).toBe(PINNED_BASE);
          expect(observed.status).toBe("running");
          expect(yield* run(box.sandboxId, "cat /home/node/marker.txt")).toBe("kept");

          yield* stack.destroy();
          yield* expectGone(box.sandboxId);
        }),
      { timeout: 120_000, exclusive: INSTANCES },
    );

    test.provider(
      "keeps a sandbox on a pinned template when an unrelated prop changes",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const pinned = (name: string) =>
            Agent37.Sandbox("Box", { template: PINNED_BASE, metadata: { name } });
          const box = yield* stack.deploy(pinned("one"));
          expect((yield* live(box.sandboxId)).template).toBe(PINNED_BASE);
          yield* run(box.sandboxId, "echo same-container > /tmp/outside-mount.txt");

          const changed = yield* stack.deploy(pinned("two"));
          expect(changed.sandboxId).toBe(box.sandboxId);
          const observed = yield* live(box.sandboxId);
          expect(observed.template).toBe(PINNED_BASE);
          expect(observed.metadata?.name).toBe("two");
          expect(yield* run(box.sandboxId, "cat /tmp/outside-mount.txt")).toBe("same-container");

          const plan = yield* stack.plan(pinned("two"));
          expect(plan.resources.Box.action).toBe("noop");

          yield* stack.destroy();
          yield* expectGone(box.sandboxId);
        }),
      { timeout: 120_000, exclusive: INSTANCES },
    );

    test.provider(
      "keeps the sandbox when mountPath is set to the folder it already has",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const box = yield* stack.deploy(Agent37.Sandbox("Box", {}));
          const defaultMount = (yield* live(box.sandboxId)).mount_path;
          expect(defaultMount).toBe("/home/node");

          const explicit = yield* stack.deploy(Agent37.Sandbox("Box", { mountPath: defaultMount }));
          expect(explicit.sandboxId).toBe(box.sandboxId);
          expect(explicit.mountPath).toBe(defaultMount);

          yield* stack.destroy();
          yield* expectGone(box.sandboxId);
        }),
      { timeout: 120_000, exclusive: INSTANCES },
    );

    test.provider(
      "replaces the sandbox on a new mount path and deletes the old one",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const box = yield* stack.deploy(Agent37.Sandbox("Box", {}));
          expect((yield* live(box.sandboxId)).mount_path).toBe("/home/node");

          const replaced = yield* stack.deploy(
            Agent37.Sandbox("Box", { mountPath: "/home/node/work" }),
          );
          expect(replaced.sandboxId).not.toBe(box.sandboxId);
          expect((yield* live(replaced.sandboxId)).mount_path).toBe("/home/node/work");
          yield* expectGone(box.sandboxId);

          const { data } = yield* sandbox.listInstances({});
          const ours = data.filter(
            (instance) =>
              instance.metadata?.["alchemy::stage"] === stack.stage &&
              instance.metadata?.["alchemy::id"] === "Box",
          );
          expect(ours.map((instance) => instance.id)).toEqual([replaced.sandboxId]);

          yield* stack.destroy();
          yield* expectGone(replaced.sandboxId);
        }),
      { timeout: 120_000, exclusive: INSTANCES },
    );

    test.provider(
      "keeps a sleeping sandbox asleep across an update and delivers its new env",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const box = yield* stack.deploy(
            Agent37.Sandbox("Box", { env: { GREETING: "hello" }, metadata: { phase: "one" } }),
          );
          yield* sandbox.sleepInstance({ id: box.sandboxId });
          expect((yield* live(box.sandboxId)).status).toBe("sleeping");

          const updated = yield* stack.deploy(
            Agent37.Sandbox("Box", { env: { GREETING: "bonjour" }, metadata: { phase: "two" } }),
          );
          expect(updated.state).toBe("sleeping");
          const asleep = yield* live(box.sandboxId);
          expect(asleep.status).toBe("sleeping");
          expect(asleep.metadata?.phase).toBe("two");

          yield* sandbox.startInstance({ id: box.sandboxId });
          expect(yield* run(box.sandboxId, "echo $GREETING")).toBe("bonjour");

          yield* stack.destroy();
          yield* expectGone(box.sandboxId);
        }),
      { timeout: 120_000, exclusive: INSTANCES },
    );

    test.provider(
      "recreates a sandbox deleted out of band",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const box = yield* stack.deploy(Agent37.Sandbox("Box", { metadata: { v: "1" } }));
          yield* sandbox.deleteInstance({ id: box.sandboxId });
          yield* expectGone(box.sandboxId);

          const recreated = yield* stack.deploy(Agent37.Sandbox("Box", { metadata: { v: "2" } }));
          expect(recreated.sandboxId).not.toBe(box.sandboxId);
          expect((yield* live(recreated.sandboxId)).metadata?.v).toBe("2");

          yield* stack.destroy();
          yield* expectGone(recreated.sandboxId);
        }),
      { timeout: 120_000, exclusive: INSTANCES },
    );

    test.provider(
      "refuses a same-named sandbox it does not own, and adopts it on request",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const name = `adopt-${stack.stage}`.slice(0, 60);
          const foreign = yield* sandbox.createInstance({
            name,
            template: "agent37-base",
            metadata: { origin: "outside" },
          });
          yield* Effect.gen(function* () {
            const program = Agent37.Sandbox("Box", { name, metadata: { team: "ours" } });

            const refused = yield* stack.deploy(program).pipe(Effect.flip);
            expect(refused._tag).toBe("OwnedBySomeoneElse");
            expect((yield* live(foreign.id)).metadata?.origin).toBe("outside");

            const adopted = yield* stack.deploy(program.pipe(adopt(true)));
            expect(adopted.sandboxId).toBe(foreign.id);
            const after = yield* live(foreign.id);
            expect(withoutGeneration(after)).toEqual({ team: "ours", ...ownership(stack, "Box") });
            expect(after.status).toBe("running");

            const plan = yield* stack.plan(program);
            expect(plan.resources.Box.action).toBe("noop");

            yield* stack.destroy();
            yield* expectGone(foreign.id);
          }).pipe(
            Effect.ensuring(
              sandbox.deleteInstance({ id: foreign.id }).pipe(
                Effect.catchTag("ResourceNotFound", () => Effect.void),
                Effect.ignore,
              ),
            ),
          );
        }),
      { timeout: 120_000, exclusive: INSTANCES },
    );

    test.provider(
      "resizes cpu and memory in place, keeping the sandbox and its data",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const box = yield* stack.deploy(
            Agent37.Sandbox("Box", { resources: { cpu: 2, memory: "4 GB" } }),
          );
          yield* run(box.sandboxId, "echo kept > /home/node/marker.txt");

          const resizedProgram = Agent37.Sandbox("Box", { resources: { cpu: 4, memory: "8 GB" } });
          const resized = yield* stack.deploy(resizedProgram);
          expect(resized.sandboxId).toBe(box.sandboxId);
          expect(resized.resources.cpu).toBe(4);
          expect(resized.resources.memoryGB).toBe(8);

          const observed = yield* live(box.sandboxId);
          expect(observed.status).toBe("running");
          expect(observed.resources.cpu).toBe(4);
          expect(observed.resources.memory).toBe(8);
          expect(yield* run(box.sandboxId, "cat /home/node/marker.txt")).toBe("kept");

          const plan = yield* stack.plan(resizedProgram);
          expect(plan.resources.Box.action).toBe("noop");

          yield* stack.destroy();
          yield* expectGone(box.sandboxId);
        }),
      { timeout: 180_000, exclusive: INSTANCES },
    );

    const target = beforeAll(deploy(TargetStack));
    afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(TargetStack));

    test.provider(
      "lookup references a sandbox another stack manages without owning it",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const { sandboxId, name } = yield* target;

          const found = yield* stack.deploy(
            Effect.gen(function* () {
              const box = Agent37.Sandbox.lookup({ sandboxId });
              return { sandboxId: box.sandboxId, name: box.name };
            }),
          );
          expect(found).toEqual({ sandboxId, name });

          yield* stack.destroy();
          expect((yield* live(sandboxId)).id).toBe(sandboxId);
        }),
      { timeout: 120_000, exclusive: INSTANCES },
    );
  },
);
