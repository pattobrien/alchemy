import * as Executor from "@alchemy.run/executor";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ExecutorApi from "@distilled.cloud/executor";
import { Credentials } from "@distilled.cloud/executor/Credentials";
import * as Effect from "effect/Effect";
import vault from "./fixtures/vault.app.ts";

const { test } = Test.make({ providers: Executor.providers() });

const greeterMain = new URL("fixtures/greeter.app.ts", import.meta.url).href;

const ambient = Effect.gen(function* () {
  const { apiBaseUrl } = yield* yield* Credentials;
  const { organization } = yield* ExecutorApi.getContext({});
  return { url: apiBaseUrl, organization };
});

const liveNames = (organization: string) =>
  ExecutorApi.listApps({ organization }).pipe(
    Effect.map((apps) =>
      apps.map((app) => app.name).filter((name) => name.startsWith("alchemy-it-on-")),
    ),
  );

const indexOf = (organization: string, appId: string) =>
  ExecutorApi.getAppSource({ organization, app: appId }).pipe(
    Effect.map((source) =>
      source.files.flatMap((file) =>
        file.path === "index.ts" && "content" in file && !("encoding" in file)
          ? [file.content]
          : [],
      ),
    ),
  );

test.provider(
  "deploys the apps declared under an instance to it, and a self-declaring app without Alchemy in its bundle",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { url, organization } = yield* ambient;

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const executor = yield* Executor.Instance("Executor", { url });
          const [declared, catalog] = yield* Effect.all([
            vault,
            Executor.CatalogApp("Linear", { entry: "linear", name: "alchemy-it-on-linear" }),
          ]).pipe(Executor.on(executor));
          const named = yield* Executor.App("Greeter", {
            executor,
            main: greeterMain,
            name: "alchemy-it-on-greeter",
          });
          return { executor, declared, catalog, named };
        }),
      );

      expect(deployed.executor).toMatchObject({ url, organization });
      expect(deployed.declared.url).toBe(url);
      expect(deployed.declared.name).toBe("alchemy-it-vault");
      expect(deployed.catalog.url).toBe(url);
      expect(deployed.named.url).toBe(url);
      const names = yield* liveNames(organization);
      expect(names.toSorted()).toEqual(["alchemy-it-on-greeter", "alchemy-it-on-linear"]);

      const [index] = yield* indexOf(organization, deployed.declared.appId);
      expect(index).toContain('from "apps"');
      expect(index).not.toMatch(/from "(?!apps["/])/);
      expect(index).not.toContain("import(");

      yield* stack.destroy();
      const remaining = yield* liveNames(organization);
      expect(remaining).toEqual([]);
    }),
  { tags: ["live"], timeout: 180_000 },
);
