import * as Executor from "@alchemy.run/executor";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ExecutorApi from "@distilled.cloud/executor";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Executor.providers() });

const v1 = new URL("fixtures/greeter.app.ts", import.meta.url).href;
const v2 = new URL("fixtures/greeter-v2.app.ts", import.meta.url).href;

const organization = ExecutorApi.getContext({}).pipe(Effect.map((context) => context.organization));

const liveApp = (name: string) =>
  Effect.gen(function* () {
    const org = yield* organization;
    const apps = yield* ExecutorApi.listApps({ organization: org });
    return apps.find((app) => app.name === name);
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

const deployedFiles = (appId: string) =>
  Effect.gen(function* () {
    const org = yield* organization;
    const source = yield* ExecutorApi.getAppSource({
      organization: org,
      app: appId,
    });
    return Object.fromEntries(
      source.files.flatMap((file) =>
        "content" in file && !("encoding" in file) ? [[file.path, file.content]] : [],
      ),
    );
  });

const allNoop = (plan: { resources: Record<string, { action: string }> }) =>
  Object.values(plan.resources).every((node) => node.action === "noop");

const greeter = (main: string, name: string) => Executor.App("Greeter", { main, name });

test.provider(
  "deploys an app, skips an unchanged redeploy, deploys changed source and deletes it",
  (stack) =>
    Effect.gen(function* () {
      const name = "alchemy-it-greeter";
      yield* stack.destroy();

      const first = yield* stack.deploy(greeter(v1, name));
      expect(first.name).toBe(name);
      expect(first.version).not.toBeNull();
      const created = yield* liveApp(name);
      expect(created?.activeVersion).toBe(first.version);

      const files = yield* deployedFiles(first.appId);
      expect(Object.keys(files).sort()).toEqual(["index.ts", "package.json"]);
      expect(JSON.parse(files["package.json"])).toEqual({
        dependencies: { apps: "0.0.1-beta.148" },
      });
      expect(files["index.ts"]).toContain('from "apps"');
      expect(files["index.ts"]).toContain("hello ${name}");

      const plan = yield* stack.plan(greeter(v1, name));
      expect(allNoop(plan)).toBe(true);
      const unchanged = yield* stack.deploy(greeter(v1, name));
      expect(unchanged.appId).toBe(first.appId);
      expect(unchanged.version).toBe(first.version);
      const versionsAfterNoop = yield* versionCount(first.appId);
      expect(versionsAfterNoop).toBe(1);

      const changed = yield* stack.deploy(greeter(v2, name));
      expect(changed.appId).toBe(first.appId);
      expect(changed.version).not.toBe(first.version);
      const redeployed = yield* liveApp(name);
      expect(redeployed?.activeVersion).toBe(changed.version);
      const versionsAfterChange = yield* versionCount(first.appId);
      expect(versionsAfterChange).toBe(2);
      const changedFiles = yield* deployedFiles(first.appId);
      expect(changedFiles["index.ts"]).toContain("Greets the caller twice.");

      yield* stack.destroy();
      const deleted = yield* liveApp(name);
      expect(deleted).toBeUndefined();
    }),
  { tags: ["live"], timeout: 120_000 },
);

test.provider(
  "replaces an app when its name changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const before = yield* stack.deploy(greeter(v1, "alchemy-it-rename-a"));
      const after = yield* stack.deploy(greeter(v1, "alchemy-it-rename-b"));
      expect(after.appId).not.toBe(before.appId);
      expect(after.name).toBe("alchemy-it-rename-b");
      const oldApp = yield* liveApp("alchemy-it-rename-a");
      expect(oldApp).toBeUndefined();
      const newApp = yield* liveApp("alchemy-it-rename-b");
      expect(newApp?.id).toBe(after.appId);

      yield* stack.destroy();
      const deleted = yield* liveApp("alchemy-it-rename-b");
      expect(deleted).toBeUndefined();
    }),
  { tags: ["live"], timeout: 120_000 },
);

test.provider(
  "adopts an app with the same name only when adoption is allowed",
  (stack) =>
    Effect.gen(function* () {
      const name = "alchemy-it-adopt";
      yield* stack.destroy();
      const org = yield* organization;
      const existing = yield* liveApp(name);
      if (existing !== undefined) {
        yield* ExecutorApi.deleteApp({ organization: org, app: existing.id });
      }
      const created = yield* ExecutorApi.createApp({
        organization: org,
        name,
        files: [
          { path: "index.ts", content: "export default {};\n" },
          { path: "package.json", content: '{"dependencies":{"apps":"0.0.1-beta.148"}}\n' },
        ],
      });

      const refused = yield* stack.deploy(greeter(v1, name)).pipe(
        Effect.as(undefined),
        Effect.catchCause((cause) =>
          Effect.succeed(
            cause.reasons
              .filter(Cause.isFailReason)
              .map((reason) => reason.error)
              .find((error) => error instanceof OwnedBySomeoneElse),
          ),
        ),
      );
      expect(refused).toBeInstanceOf(OwnedBySomeoneElse);

      const adopted = yield* stack.deploy(greeter(v1, name).pipe(adopt(true)));
      expect(adopted.appId).toBe(created.id);
      expect(adopted.version).not.toBeNull();
      const live = yield* liveApp(name);
      expect(live?.activeVersion).toBe(adopted.version);

      yield* stack.destroy();
      const deleted = yield* liveApp(name);
      expect(deleted).toBeUndefined();
    }),
  { tags: ["live"], timeout: 120_000 },
);

test.provider(
  "treats an app deleted out of band as already deleted",
  (stack) =>
    Effect.gen(function* () {
      const name = "alchemy-it-gone";
      yield* stack.destroy();
      const deployed = yield* stack.deploy(greeter(v1, name));
      const org = yield* organization;
      yield* ExecutorApi.deleteApp({ organization: org, app: deployed.appId });

      const forbidden = yield* ExecutorApi.deleteApp({
        organization: org,
        app: deployed.appId,
      }).pipe(Effect.flip);
      expect(forbidden._tag).toBe("OrganizationForbidden");

      yield* stack.destroy();
      const deleted = yield* liveApp(name);
      expect(deleted).toBeUndefined();
    }),
  { tags: ["live"], timeout: 120_000 },
);
