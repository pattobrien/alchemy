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
const apps2 = new URL("fixtures/greeter-apps2/", import.meta.url).href;
const apps2Changed = new URL("fixtures/greeter-apps2-changed/", import.meta.url).href;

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

const deployedFiles = (appId: string, deployment?: string) =>
  Effect.gen(function* () {
    const org = yield* organization;
    const source = yield* ExecutorApi.getAppSource({
      organization: org,
      app: appId,
      ...(deployment === undefined ? {} : { deployment }),
    });
    const inline = new Map<string, string>();
    for (const file of source.files) {
      if (!("content" in file)) continue;
      inline.set(
        file.path,
        "encoding" in file ? Buffer.from(file.content, "base64").toString("utf8") : file.content,
      );
    }
    if (inline.size === source.files.length) return Object.fromEntries(inline);
    const display = yield* ExecutorApi.getAppSourceDisplay({
      organization: org,
      app: appId,
      ...(deployment === undefined ? {} : { deployment }),
    });
    return Object.fromEntries(
      display.files.flatMap((file) =>
        file.content === undefined ? [] : [[file.path, file.content]],
      ),
    );
  });

const allNoop = (plan: { resources: Record<string, { action: string }> }) =>
  Object.values(plan.resources).every((node) => node.action === "noop");

const greeter = (main: string, name: string) => Executor.App("Greeter", { main, name });
const apps2App = (directory: string, name: string) =>
  Executor.App("GreeterApps2", { directory, name });
const formatChange = (name: string) => Executor.App("Greeter", { directory: apps2, name });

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

      const notFound = yield* ExecutorApi.deleteApp({
        organization: org,
        app: deployed.appId,
      }).pipe(Effect.flip);
      expect(notFound._tag).toBe("AppNotFound");

      yield* stack.destroy();
      const deleted = yield* liveApp(name);
      expect(deleted).toBeUndefined();
    }),
  { tags: ["live"], timeout: 120_000 },
);

test.provider(
  "deploys an apps 2 app as source, skips an unchanged redeploy, updates source and deletes it",
  (stack) =>
    Effect.gen(function* () {
      const name = "alchemy-it-greeter-apps2";
      yield* stack.destroy();

      const first = yield* stack.deploy(apps2App(apps2, name));
      expect(first.name).toBe(name);
      expect(first.version).not.toBeNull();
      const created = yield* liveApp(name);
      expect(created?.activeVersion).toBeNull();
      expect(created?.hostDeployment).toBe(first.version);
      expect(Object.keys(created?.requirements.accounts ?? {})).toEqual([]);

      const files = yield* deployedFiles(first.appId, first.version ?? undefined);
      expect(Object.keys(files).sort()).toEqual([
        "greeting.ts",
        "index.ts",
        "package.json",
        "src/format.ts",
      ]);
      expect(JSON.parse(files["package.json"] ?? "")).toEqual({
        name: "greeter-apps2",
        private: true,
        type: "module",
        dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
      });
      expect(files["index.ts"]).toContain('from "apps"');
      expect(files["src/format.ts"]).toContain("hello ${name}");

      const plan = yield* stack.plan(apps2App(apps2, name));
      expect(allNoop(plan)).toBe(true);
      const unchanged = yield* stack.deploy(apps2App(apps2, name));
      expect(unchanged.appId).toBe(first.appId);
      expect(unchanged.version).toBe(first.version);
      const still = yield* liveApp(name);
      expect(still?.hostDeployment).toBe(first.version);

      const changed = yield* stack.deploy(apps2App(apps2Changed, name));
      expect(changed.appId).toBe(first.appId);
      expect(changed.version).not.toBe(first.version);
      const redeployed = yield* liveApp(name);
      expect(redeployed?.hostDeployment).toBe(changed.version);
      const changedFiles = yield* deployedFiles(first.appId, changed.version ?? undefined);
      expect(changedFiles["src/format.ts"]).toContain("hello again");

      const planAfterChange = yield* stack.plan(apps2App(apps2Changed, name));
      expect(allNoop(planAfterChange)).toBe(true);

      yield* stack.destroy();
      const deleted = yield* liveApp(name);
      expect(deleted).toBeUndefined();
    }),
  { tags: ["live"], timeout: 120_000 },
);

test.provider(
  "replaces a current-format app when its source changes to an apps 2 directory",
  (stack) =>
    Effect.gen(function* () {
      const name = "alchemy-it-format-change";
      yield* stack.destroy();
      const before = yield* stack.deploy(greeter(v1, name));
      expect(before.version).not.toBeNull();
      expect((yield* liveApp(name))?.activeVersion).toBe(before.version);

      const after = yield* stack.deploy(formatChange(name));
      expect(after.appId).not.toBe(before.appId);
      expect(after.version).not.toBeNull();
      const live = yield* liveApp(name);
      expect(live?.id).toBe(after.appId);
      expect(live?.activeVersion).toBeNull();
      expect(live?.hostDeployment).toBe(after.version);

      yield* stack.destroy();
      expect(yield* liveApp(name)).toBeUndefined();
    }),
  { tags: ["live"], timeout: 120_000 },
);
