import * as Executor from "@alchemy.run/executor";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ExecutorApi from "@distilled.cloud/executor";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Executor.providers() });

const organization = ExecutorApi.getContext({}).pipe(Effect.map((context) => context.organization));

const liveApps = (name: string) =>
  Effect.gen(function* () {
    const org = yield* organization;
    const apps = yield* ExecutorApi.listApps({ organization: org });
    return apps.filter((app) => app.name === name);
  });

const versionCount = (appId: string) =>
  Effect.gen(function* () {
    const org = yield* organization;
    const versions = yield* ExecutorApi.listAppVersions({
      organization: org,
      app: appId,
    });
    return versions.length;
  });

const removeByName = (name: string) =>
  Effect.gen(function* () {
    const org = yield* organization;
    const apps = yield* liveApps(name);
    for (const app of apps) {
      yield* ExecutorApi.deleteApp({ organization: org, app: app.id });
    }
  });

const allNoop = (plan: { resources: Record<string, { action: string }> }) =>
  Object.values(plan.resources).every((node) => node.action === "noop");

test.provider(
  "installs a catalog app, leaves it alone on redeploy and deletes it",
  (stack) =>
    Effect.gen(function* () {
      const name = "alchemy-it-linear";
      yield* stack.destroy();
      yield* removeByName(name);
      const linear = Executor.CatalogApp("Linear", { entry: "linear", name });

      const installed = yield* stack.deploy(linear);
      expect(installed.name).toBe(name);
      expect(installed.version).not.toBeNull();
      const [live] = yield* liveApps(name);
      expect(live?.id).toBe(installed.appId);
      expect(live?.copiedFrom?.reference).toMatch(/\/apps\/linear\.json$/);

      const plan = yield* stack.plan(linear);
      expect(allNoop(plan)).toBe(true);
      const again = yield* stack.deploy(linear);
      expect(again).toEqual(installed);
      const afterRedeploy = yield* liveApps(name);
      expect(afterRedeploy.map((app) => app.id)).toEqual([installed.appId]);
      const versions = yield* versionCount(installed.appId);
      expect(versions).toBe(1);

      yield* stack.destroy();
      const remaining = yield* liveApps(name);
      expect(remaining).toEqual([]);
    }),
  { tags: ["live"], timeout: 120_000 },
);

test.provider(
  "observes an existing install of the same entry instead of reinstalling it",
  (stack) =>
    Effect.gen(function* () {
      const name = "alchemy-it-linear-existing";
      yield* stack.destroy();
      yield* removeByName(name);
      const org = yield* organization;
      const existing = yield* ExecutorApi.installApp({ organization: org, entry: "linear", name });

      const adopted = yield* stack.deploy(
        Executor.CatalogApp("Linear", { entry: "linear", name }).pipe(adopt(true)),
      );
      expect(adopted.appId).toBe(existing.id);
      expect(adopted.version).toBe(existing.activeVersion);
      const live = yield* liveApps(name);
      expect(live.map((app) => app.id)).toEqual([existing.id]);
      const versions = yield* versionCount(existing.id);
      expect(versions).toBe(1);

      yield* stack.destroy();
      const remaining = yield* liveApps(name);
      expect(remaining).toEqual([]);
    }),
  { tags: ["live"], timeout: 120_000 },
);
