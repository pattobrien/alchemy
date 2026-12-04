import * as Agent37 from "@alchemy.run/agent37";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { createTemplate, deleteTemplate, getTemplate } from "@distilled.cloud/agent37/sandbox";
import * as Alchemy from "alchemy";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Agent37.providers(), state: Alchemy.localState() });

const BUSYBOX_136 = "docker.io/library/busybox:1.36";
const BUSYBOX_137 = "docker.io/library/busybox:1.37";

const explicitName = (kind: string, stage: string) =>
  `alchemy-it-tpl-${kind}-${stage}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .slice(0, 63)
    .replace(/-+$/, "");

const presence = (name: string) =>
  getTemplate({ name }).pipe(
    Effect.map(() => "present" as const),
    Effect.catchTag("ResourceNotFound", () => Effect.succeed("gone" as const)),
  );

const expectGone = (name: string) =>
  presence(name).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (state) => state === "gone",
      times: 10,
    }),
    Effect.map((state) => expect(state).toBe("gone")),
  );

const actionOf = (plan: { resources: Record<string, { action: string }> }, id: string) =>
  plan.resources[id]?.action;

const loseCommittedState = (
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

describe(
  "Agent37.Template",
  { tags: ["live", "provider:agent37", "provider:agent37:template"] },
  () => {
    test.provider(
      "registers a registry image, updates settings in place, and plans no change when unchanged",
      (stack) =>
        Effect.gen(function* () {
          const template = (props: { description?: string; defaultPort?: number }) =>
            Agent37.Template("Registry", {
              image: BUSYBOX_136,
              entrypoint: ["sleep", "infinity"],
              ...props,
            });

          yield* stack.destroy();

          const v1 = yield* stack.deploy(template({ description: "first", defaultPort: 8080 }));
          expect(v1.scope).toBe("workspace");
          expect(v1.status).toBe("ready");
          expect(v1.imageRef).toBe(BUSYBOX_136);
          expect(v1.imageDigest).toMatch(/^sha256:/);
          expect(v1.sourceHash).toBeUndefined();
          const created = yield* getTemplate({ name: v1.name });
          expect(created.revision).toBe(v1.revision);
          expect(created.description).toBe("first");
          expect(created.default_port).toBe(8080);
          expect(created.entrypoint).toEqual(["sleep", "infinity"]);
          expect(created.public).toBe(false);

          const unchanged = yield* stack.plan(
            template({ description: "first", defaultPort: 8080 }),
          );
          expect(actionOf(unchanged, "Registry")).toBe("noop");

          const v2 = yield* stack.deploy(template({ description: "second", defaultPort: 9090 }));
          expect(v2.name).toBe(v1.name);
          expect(v2.revision).toBe(v1.revision);
          const updated = yield* getTemplate({ name: v1.name });
          expect(updated.description).toBe("second");
          expect(updated.default_port).toBe(9090);
          expect(updated.entrypoint).toEqual(["sleep", "infinity"]);
          expect(updated.image_ref).toBe(BUSYBOX_136);
          expect(updated.image_digest).toBe(v1.imageDigest);
          expect(updated.revision).toBe(v1.revision);

          const v3 = yield* stack.deploy(template({}));
          expect(v3.description ?? "").toBe("");
          expect(v3.defaultPort).toBeUndefined();
          const cleared = yield* getTemplate({ name: v1.name });
          expect(cleared.description ?? "").toBe("");
          expect(cleared.default_port).toBeNull();
          expect(cleared.entrypoint).toEqual(["sleep", "infinity"]);
          expect(cleared.revision).toBe(v1.revision);
          const clearedPlan = yield* stack.plan(template({}));
          expect(actionOf(clearedPlan, "Registry")).toBe("noop");

          yield* stack.destroy();
          yield* expectGone(v1.name);
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "publishes a new revision for a new entrypoint and a new image",
      (stack) =>
        Effect.gen(function* () {
          const template = (props: { image: string; entrypoint: string[] }) =>
            Agent37.Template("Revisions", {
              description: "kept",
              defaultPort: 7070,
              ...props,
            });

          yield* stack.destroy();

          const v1 = yield* stack.deploy(
            template({ image: BUSYBOX_136, entrypoint: ["sleep", "infinity"] }),
          );
          expect(v1.revision).toBeDefined();

          const v2 = yield* stack.deploy(
            template({ image: BUSYBOX_136, entrypoint: ["sleep", "3600"] }),
          );
          expect(v2.name).toBe(v1.name);
          expect(v2.revision).toBe((v1.revision ?? 0) + 1);
          const afterEntrypoint = yield* getTemplate({ name: v1.name });
          expect(afterEntrypoint.entrypoint).toEqual(["sleep", "3600"]);
          expect(afterEntrypoint.image_ref).toBe(BUSYBOX_136);
          expect(afterEntrypoint.description).toBe("kept");
          expect(afterEntrypoint.default_port).toBe(7070);

          const v3 = yield* stack.deploy(
            template({ image: BUSYBOX_137, entrypoint: ["sleep", "3600"] }),
          );
          expect(v3.name).toBe(v1.name);
          expect(v3.revision).toBe((v2.revision ?? 0) + 1);
          const afterImage = yield* getTemplate({ name: v1.name });
          expect(afterImage.image_ref).toBe(BUSYBOX_137);
          expect(afterImage.image_digest).not.toBe(v1.imageDigest);
          expect(afterImage.entrypoint).toEqual(["sleep", "3600"]);
          expect(afterImage.description).toBe("kept");
          expect(afterImage.default_port).toBe(7070);
          expect(afterImage.revisions?.map((revision) => revision.revision)).toEqual([
            v3.revision,
            v2.revision,
            v1.revision,
          ]);

          yield* stack.destroy();
          yield* expectGone(v1.name);
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "looks up a system template without managing it",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const base = yield* stack.deploy(
            Effect.sync(() => {
              const template = Agent37.Template.lookup({ name: "agent37-base" });
              return {
                name: template.name,
                scope: template.scope,
                imageRef: template.imageRef,
                revision: template.revision,
              };
            }),
          );
          expect(base.name).toBe("agent37-base");
          expect(base.scope).toBe("system");
          expect(base.imageRef).toEqual(expect.any(String));
          expect(base.revision).toBeUndefined();
          yield* stack.destroy();
          const system = yield* presence("agent37-base");
          expect(system).toBe("present");
        }),
      { timeout: 60_000 },
    );

    test.provider(
      "recovers a template whose create committed no state",
      (stack) =>
        Effect.gen(function* () {
          const template = (description: string) =>
            Agent37.Template("Recovered", {
              image: BUSYBOX_137,
              entrypoint: ["sleep", "infinity"],
              description,
            });

          yield* stack.destroy();

          const v1 = yield* stack.deploy(template("first"));
          yield* loseCommittedState(stack, "Recovered");

          const recovered = yield* stack.deploy(template("second"));
          expect(recovered.name).toBe(v1.name);
          expect(recovered.revision).toBe(v1.revision);
          const live = yield* getTemplate({ name: v1.name });
          expect(live.description).toBe("second");

          yield* stack.destroy();
          yield* expectGone(v1.name);
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "replaces a template when its name changes and leaves no old template",
      (stack) =>
        Effect.gen(function* () {
          const first = explicitName("rename-a", stack.stage);
          const second = explicitName("rename-b", stack.stage);
          const named = (name: string) =>
            Agent37.Template("Renamed", {
              name,
              image: BUSYBOX_137,
              entrypoint: ["sleep", "infinity"],
            });

          yield* stack.destroy();

          const v1 = yield* stack.deploy(named(first));
          expect(v1.name).toBe(first);
          const firstPresence = yield* presence(first);
          expect(firstPresence).toBe("present");

          const v2 = yield* stack.deploy(named(second));
          expect(v2.name).toBe(second);
          const secondPresence = yield* presence(second);
          expect(secondPresence).toBe("present");
          yield* expectGone(first);

          yield* stack.destroy();
          yield* expectGone(second);
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "refuses a template name that exists outside the stack",
      (stack) =>
        Effect.gen(function* () {
          const name = explicitName("foreign", stack.stage);

          yield* stack.destroy();
          const before = yield* presence(name);
          expect(before).toBe("gone");
          yield* Effect.addFinalizer(() =>
            deleteTemplate({ name }).pipe(
              Effect.catchTag("ResourceNotFound", () => Effect.void),
              Effect.ignore,
            ),
          );
          const foreign = yield* createTemplate({
            name,
            image_ref: BUSYBOX_137,
            description: "not alchemy's",
          });

          const error = yield* stack
            .deploy(Agent37.Template("Foreign", { name, image: BUSYBOX_136, description: "mine" }))
            .pipe(Effect.flip);
          expect(error._tag).toBe("OwnedBySomeoneElse");

          const untouched = yield* getTemplate({ name });
          expect(untouched.description).toBe("not alchemy's");
          expect(untouched.image_ref).toBe(BUSYBOX_137);
          expect(untouched.revision).toBe(foreign.revision);

          yield* stack.destroy();
          const after = yield* presence(name);
          expect(after).toBe("present");
        }),
      { timeout: 120_000 },
    );

    test.provider.skipIf(!!process.env.FAST)(
      "builds a Dockerfile in the cloud, rebuilds only on a changed context, and reports a failed build",
      (stack) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const context = yield* fs.makeTempDirectoryScoped({ prefix: "agent37-template-" });
          yield* fs.writeFileString(path.join(context, "hello.txt"), "hello from alchemy\n");
          yield* fs.writeFileString(
            path.join(context, "Dockerfile"),
            `FROM ${BUSYBOX_137}\nCOPY hello.txt /opt/hello.txt\nCMD ["sleep", "infinity"]\n`,
          );
          const template = Agent37.Template("Built", {
            context,
            description: "cloud build",
            defaultPort: 8080,
            entrypoint: ["sleep", "3600"],
          });

          yield* stack.destroy();

          const built = yield* stack.deploy(template);
          expect(built.status).toBe("ready");
          expect(built.imageRef).toBeUndefined();
          expect(built.imageDigest).toMatch(/^sha256:/);
          expect(built.sourceHash).toBeDefined();
          expect(built.entrypoint).toEqual(["sleep", "3600"]);
          const live = yield* getTemplate({ name: built.name });
          expect(live.revision).toBe(built.revision);
          expect(live.revisions?.map((revision) => revision.revision)).toEqual([2, 1]);
          expect(live.description).toBe("cloud build");
          expect(live.default_port).toBe(8080);
          expect(live.entrypoint).toEqual(["sleep", "3600"]);

          const unchangedPlan = yield* stack.plan(template);
          expect(actionOf(unchangedPlan, "Built")).toBe("noop");
          const redeployed = yield* stack.deploy(template);
          expect(redeployed.revision).toBe(built.revision);
          const afterRedeploy = yield* getTemplate({ name: built.name });
          expect(afterRedeploy.revisions).toHaveLength(2);

          yield* fs.writeFileString(path.join(context, "hello.txt"), "hello again\n");
          const rebuilt = yield* stack.deploy(template);
          expect(rebuilt.name).toBe(built.name);
          expect(rebuilt.revision).toBe((built.revision ?? 0) + 1);
          expect(rebuilt.sourceHash).not.toBe(built.sourceHash);
          const afterRebuild = yield* getTemplate({ name: built.name });
          expect(afterRebuild.revision).toBe(rebuilt.revision);
          expect(afterRebuild.entrypoint).toEqual(["sleep", "3600"]);

          const broken = yield* fs.makeTempDirectoryScoped({ prefix: "agent37-template-broken-" });
          yield* fs.writeFileString(
            path.join(broken, "Dockerfile"),
            `FROM ${BUSYBOX_137}\nRUN echo alchemy-build-marker && false\n`,
          );
          const failure = yield* stack
            .deploy(Agent37.Template("Broken", { context: broken }))
            .pipe(Effect.flip);
          if (!(failure instanceof Agent37.TemplateBuildFailed)) {
            return yield* Effect.die(failure);
          }
          expect(failure.code).toBe("build_failed");
          expect(failure.logs).toContain("alchemy-build-marker");
          const brokenPresence = yield* presence(failure.template);
          expect(brokenPresence).toBe("gone");

          yield* stack.destroy();
          yield* expectGone(built.name);
        }),
      { timeout: 240_000 },
    );

    test.provider.skipIf(!!process.env.FAST)(
      "deletes an explicitly named template first when its source kind changes",
      (stack) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const name = explicitName("kind", stack.stage);
          const context = yield* fs.makeTempDirectoryScoped({ prefix: "agent37-template-kind-" });
          yield* fs.writeFileString(
            path.join(context, "Dockerfile"),
            `FROM ${BUSYBOX_137}\nCMD ["sleep", "infinity"]\n`,
          );

          yield* stack.destroy();

          const registered = yield* stack.deploy(
            Agent37.Template("Kind", {
              name,
              image: BUSYBOX_137,
              entrypoint: ["sleep", "infinity"],
            }),
          );
          expect(registered.imageRef).toBe(BUSYBOX_137);

          const switched = Agent37.Template("Kind", { name, context });
          const switchPlan = yield* stack.plan(switched);
          expect(actionOf(switchPlan, "Kind")).toBe("replace");
          const built = yield* stack.deploy(switched);
          expect(built.name).toBe(name);
          expect(built.imageRef).toBeUndefined();
          const live = yield* getTemplate({ name });
          expect(live.image_ref).toBeUndefined();
          expect(live.image_digest).toBe(built.imageDigest);
          expect(live.revision).toBe(built.revision);

          yield* stack.destroy();
          yield* expectGone(name);
        }),
      { timeout: 180_000 },
    );
  },
);
