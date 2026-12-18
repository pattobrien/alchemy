import * as crypto from "node:crypto";
import * as Executor from "@distilled.cloud/executor";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Artifacts from "alchemy/Artifacts";
import * as Bundle from "alchemy/Bundle/Bundle";
import { findCwdForBundle, resolveMainPath } from "alchemy/Bundle/TempRoot";
import { isResolved } from "alchemy/Diff";
import type { InputProps } from "alchemy/Input";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import type * as rolldown from "rolldown";
import { type InstanceAttributes, onTarget } from "./Instance.ts";
import { type Instance, isOn, makeInstances } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface AppProps {
  /**
   * The instance to deploy to, as `Executor.Instance` returns it.
   * @default the instance the Executor credentials name, with `EXECUTOR_URL`
   */
  executor?: InstanceAttributes;
  /**
   * Entry module of the app, as a path or a `file:` URL. It is bundled into
   * the app's root `index.ts`; `apps` and its subpaths stay imports and every
   * other dependency is inlined.
   */
  main: string;
  /**
   * App name in the Executor organization. Changing it renames the app, which
   * keeps its id, accounts and data and changes its tool namespace.
   * @default the logical id
   */
  name?: string;
}

export interface AppAttributes {
  /** App id, `app_…`. */
  appId: string;
  /** App name in the Executor organization. */
  name: string;
  /** Active version id, or `null` for an app that was never deployed. */
  version: string | null;
  /** Origin of the instance the app is on. */
  url: string;
}

export type AppResource = Resource<"Executor.App", AppProps, AppAttributes, never, Providers>;

/**
 * The `Executor.App` resource. `App` in `./App.ts` declares it, so that an
 * app's own module can import that one without this one's bundler.
 */
export const AppResource = Resource<AppResource>("Executor.App");

export const declareApp = onTarget((id: string, props: InputProps<AppProps>) =>
  AppResource(id, props),
);

export class AppFrameworkNotFound extends Data.TaggedError("AppFrameworkNotFound")<{
  readonly message: string;
  readonly main: string;
}> {}

export class AppBundleSplit extends Data.TaggedError("AppBundleSplit")<{
  readonly message: string;
  readonly main: string;
  readonly files: ReadonlyArray<string>;
}> {}

interface SourceFile {
  readonly path: string;
  readonly content: string;
}

const FrameworkPackage = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));

const appsFramework = (found: (packageJsonPath: string) => void): rolldown.Plugin => ({
  name: "executor:apps",
  resolveId: {
    filter: { id: /^apps(?:\/|$)/ },
    async handler(source, importer, options) {
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (resolved?.packageJsonPath !== undefined) found(resolved.packageJsonPath);
      return { id: source, external: true };
    },
  },
});

const bundleSource = Effect.fn(function* (main: string) {
  const fs = yield* FileSystem.FileSystem;
  const entry = yield* resolveMainPath(main);
  const cwd = yield* findCwdForBundle(entry);
  const framework: Array<string> = [];
  const output = yield* Bundle.build(
    {
      input: entry,
      cwd,
      platform: "browser",
      external: [/^node:/],
      resolve: {
        conditionNames: ["workerd", "worker", "browser", "module", "import", "default"],
      },
      plugins: [appsFramework((packageJsonPath) => framework.push(packageJsonPath))],
    },
    {
      format: "esm",
      codeSplitting: false,
      entryFileNames: "index.js",
      sourcemap: false,
    },
  );
  if (output.files.length > 1) {
    return yield* new AppBundleSplit({
      message: `Executor app ${main} bundled into ${output.files.length} files; an app ships one index.ts`,
      main,
      files: output.files.map((file) => file.path),
    });
  }
  const packageJsonPath = framework[0];
  if (packageJsonPath === undefined) {
    return yield* new AppFrameworkNotFound({
      message: `Executor app ${main} must import "apps", installed where ${main} can resolve it`,
      main,
    });
  }
  const { version } = yield* fs
    .readFileString(packageJsonPath)
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(FrameworkPackage)));
  const [index] = output.files;
  return [
    {
      path: "index.ts",
      content:
        typeof index.content === "string" ? index.content : new TextDecoder().decode(index.content),
    },
    {
      path: "package.json",
      content: `${JSON.stringify({ dependencies: { apps: version } }, null, 2)}\n`,
    },
  ] satisfies ReadonlyArray<SourceFile>;
});

const blobId = (bytes: Uint8Array) =>
  crypto.createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");

const deployedBlobId = (file: Executor.GetAppSourceResponseFilesItem) =>
  "object" in file
    ? file.object
    : "encoding" in file
      ? blobId(Buffer.from(file.content, "base64"))
      : blobId(new TextEncoder().encode(file.content));

const sameFiles = (
  desired: ReadonlyArray<SourceFile>,
  deployed: ReadonlyArray<Executor.GetAppSourceResponseFilesItem>,
) => {
  const live = new Map(deployed.map((file) => [file.path, deployedBlobId(file)]));
  return (
    live.size === desired.length &&
    desired.every((file) => live.get(file.path) === blobId(new TextEncoder().encode(file.content)))
  );
};

type Observed = Pick<Executor.GetAppResponse, "id" | "name" | "activeVersion">;

const toAttrs = (instance: Instance, app: Observed): AppAttributes => ({
  appId: app.id,
  name: app.name,
  version: app.activeVersion ?? null,
  url: instance.url,
});

export const AppProvider = () =>
  Provider.effect(
    AppResource,
    Effect.gen(function* () {
      const instances = yield* makeInstances;

      const source = (main: string) => bundleSource(main).pipe(Artifacts.cached("source"));

      const isDeployed = Effect.fn(function* (
        instance: Instance,
        app: Observed,
        files: ReadonlyArray<SourceFile>,
      ) {
        if (app.activeVersion == null) return false;
        const deployed = yield* instance.run(
          Executor.getAppSource({ organization: instance.organization, app: app.id }),
        );
        return sameFiles(files, deployed.files);
      });

      return {
        stables: ["appId"],
        list: () =>
          Effect.gen(function* () {
            const instance = yield* instances.of(undefined);
            const apps = yield* instance.apps.list;
            return apps
              .filter((app) => app.copiedFrom === null)
              .map((app) => toAttrs(instance, app));
          }),
        diff: Effect.fn(function* ({ id, news, output }) {
          if (!isResolved(news) || output === undefined) return undefined;
          const instance = yield* instances.of(news.executor);
          if (!isOn(output, instance)) return { action: "replace" } as const;
          const app = yield* instance.apps.byId(output.appId);
          if (app === undefined || app.name !== (news.name ?? id) || output.url === undefined) {
            return { action: "update" } as const;
          }
          const files = yield* source(news.main);
          const deployed = yield* isDeployed(instance, app, files);
          return deployed ? ({ action: "noop" } as const) : ({ action: "update" } as const);
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const instance = yield* instances.of(news.executor);
          const { organization, run } = instance;
          const name = news.name ?? id;
          const files = yield* source(news.main);

          const observed = yield* instance.apps.observe(
            output !== undefined && isOn(output, instance) ? output.appId : undefined,
            name,
          );
          if (observed === undefined) {
            const created = yield* run(
              Executor.deployNewApp({ organization, name, files: [...files] }),
            );
            return toAttrs(instance, created);
          }

          const named =
            observed.name === name ? observed : yield* instance.apps.rename(observed.id, name);

          if (yield* isDeployed(instance, named, files)) return toAttrs(instance, named);
          const result = yield* run(
            Executor.deployApp({ organization, app: named.id, body: { files: [...files] } }),
          );
          return toAttrs(instance, result.app);
        }),
        delete: Effect.fn(function* ({ olds, output }) {
          const instance = yield* instances.of(olds.executor);
          yield* instance.apps.remove(output.appId);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const instance = yield* instances.of(olds?.executor);
          const owned =
            output === undefined || !isOn(output, instance)
              ? undefined
              : yield* instance.apps.byId(output.appId);
          if (owned !== undefined) return toAttrs(instance, owned);
          const named = yield* instance.apps.byName(olds?.name ?? id);
          return named === undefined ? undefined : Unowned(toAttrs(instance, named));
        }),
      };
    }),
  );
