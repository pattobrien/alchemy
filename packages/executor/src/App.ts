import * as crypto from "node:crypto";
import * as Executor from "@distilled.cloud/executor";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Bundle from "alchemy/Bundle/Bundle";
import { findCwdForBundle, resolveMainPath } from "alchemy/Bundle/TempRoot";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import type * as rolldown from "rolldown";
import { makeApps, type ListedApp } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface AppProps {
  /**
   * Entry module of the app, as a path or a `file:` URL. It is bundled into
   * the app's root `index.ts`; `apps` and its subpaths stay imports and every
   * other dependency is inlined.
   */
  main: string;
  /**
   * App name in the Executor organization. Changing it replaces the app.
   * @default the logical id
   */
  name?: string;
}

export type App = Resource<
  "Executor.App",
  AppProps,
  {
    /** App id, `app_…`. */
    appId: string;
    /** App name in the Executor organization. */
    name: string;
    /** Active version id, or `null` for an app that was never deployed. */
    version: string | null;
  },
  never,
  Providers
>;

/**
 * An Executor app deployed from local source. `main` is bundled into a single
 * `index.ts` next to a `package.json` that pins `apps` to the version
 * installed for `main`. A deploy whose files match the active version is
 * skipped, so an unchanged app keeps its version.
 *
 * An app that already has the name is adopted only with `--adopt` or
 * `adopt(true)`.
 *
 * @example
 * ```typescript
 * export const slack = Executor.App("slack", {
 *   main: new URL("slack.app.ts", import.meta.url).href,
 * });
 * ```
 *
 * @resource
 * @product App
 */
export const App = Resource<App>("Executor.App");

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

const toAttrs = (app: Pick<ListedApp, "id" | "name" | "activeVersion">) => ({
  appId: app.id,
  name: app.name,
  version: app.activeVersion ?? null,
});

export const AppProvider = () =>
  Provider.effect(
    App,
    Effect.gen(function* () {
      const apps = yield* makeApps;
      const getAppSource = yield* Executor.getAppSource;
      const deployNewApp = yield* Executor.deployNewApp;
      const deployApp = yield* Executor.deployApp;

      const isDeployed = Effect.fn(function* (app: ListedApp, files: ReadonlyArray<SourceFile>) {
        if (app.activeVersion == null) return false;
        const organization = yield* apps.organization;
        const source = yield* getAppSource({ organization, app: app.id });
        return sameFiles(files, source.files);
      });

      return {
        stables: ["appId"],
        list: () =>
          Effect.map(apps.list, (all) => all.filter((app) => app.copiedFrom === null).map(toAttrs)),
        diff: Effect.fn(function* ({ id, news, output }) {
          if (!isResolved(news) || output === undefined) return undefined;
          if ((news.name ?? id) !== output.name) return { action: "replace" } as const;
          const app = yield* apps.byId(output.appId);
          if (app === undefined) return { action: "update" } as const;
          const files = yield* bundleSource(news.main);
          const deployed = yield* isDeployed(app, files);
          return deployed ? ({ action: "noop" } as const) : ({ action: "update" } as const);
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const organization = yield* apps.organization;
          const name = news.name ?? id;
          const files = yield* bundleSource(news.main);
          const observed = yield* apps.observe(output?.appId, name);
          if (observed === undefined) {
            const created = yield* deployNewApp({ organization, name, files: [...files] });
            return toAttrs(created);
          }
          const deployed = yield* isDeployed(observed, files);
          if (deployed) return toAttrs(observed);
          const result = yield* deployApp({
            organization,
            app: observed.id,
            body: { files: [...files] },
          });
          return toAttrs(result.app);
        }),
        delete: ({ output }) => apps.remove(output.appId),
        read: Effect.fn(function* ({ id, olds, output }) {
          const owned = output === undefined ? undefined : yield* apps.byId(output.appId);
          if (owned !== undefined) return toAttrs(owned);
          const named = yield* apps.byName(olds?.name ?? id);
          return named === undefined ? undefined : Unowned(toAttrs(named));
        }),
      };
    }),
  );
