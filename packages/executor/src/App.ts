import * as crypto from "node:crypto";
import { fileURLToPath } from "node:url";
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
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as rolldown from "rolldown";
import { makeApps } from "./internal.ts";
import type { Providers } from "./Providers.ts";

interface AppCommonProps {
  /**
   * App name in the Executor organization. Changing it replaces the app.
   * @default the logical id
   */
  name?: string;
}

export interface BundledAppProps extends AppCommonProps {
  /**
   * Entry module of a current-format app, as a path or a `file:` URL. It is
   * bundled into the app's root `index.ts`; `apps` and its subpaths stay
   * imports and every other dependency is inlined.
   */
  main: string;
  directory?: never;
}

export interface DirectoryAppProps extends AppCommonProps {
  /**
   * Root directory of an apps 2 app, as a path or a `file:` URL. The
   * directory is shipped as source, unchanged: its `index.ts`, its own
   * `package.json`, and every other source file under it. Executor builds and
   * installs dependencies for apps 2.
   */
  directory: string;
  main?: never;
}

export type AppProps = BundledAppProps | DirectoryAppProps;

export type App = Resource<
  "Executor.App",
  AppProps,
  {
    /** App id, `app_…`. */
    appId: string;
    /** App name in the Executor organization. */
    name: string;
    /**
     * Active version id, or the active app-host deployment id (`dpl_…`) for
     * an apps 2 app; `null` while nothing is deployed.
     */
    version: string | null;
  },
  never,
  Providers
>;

/**
 * An Executor app deployed from local source. `main` bundles a current-format
 * app into a single `index.ts` next to a `package.json` that pins `apps` to
 * the version installed for `main`. `directory` ships an apps 2 app as source
 * files; Executor's app host builds it. A deploy whose files match the active
 * version or deployment is skipped, so an unchanged app keeps its version.
 *
 * An app that already has the name is adopted only with `--adopt` or
 * `adopt(true)`.
 *
 * @example
 * ```typescript
 * export const slack = Executor.App("slack", {
 *   main: new URL("slack.app.ts", import.meta.url).href,
 * });
 * export const notes = Executor.App("notes", {
 *   directory: new URL("notes-app/", import.meta.url).href,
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

export class AppSourceInvalid extends Data.TaggedError("AppSourceInvalid")<{
  readonly message: string;
  readonly directory: string;
}> {}

export class AppFormatMismatch extends Data.TaggedError("AppFormatMismatch")<{
  readonly message: string;
  readonly appId: string;
  readonly live: AppFormat;
  readonly desired: AppFormat;
}> {}

type SourceFile =
  | {
      readonly path: string;
      readonly content: string;
    }
  | {
      readonly path: string;
      readonly content: string;
      readonly encoding: "base64";
    };

type AppFormat = "today" | "apps2";

type ActiveApp = {
  readonly id: string;
  readonly name: string;
  readonly activeVersion?: string | null | undefined;
  readonly hostDeployment?: string | null | undefined;
};

const FrameworkPackage = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));
const AppManifest = Schema.fromJsonString(
  Schema.Struct({
    dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
);

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const decodeUtf8 = (bytes: Uint8Array): string | undefined => {
  try {
    return utf8.decode(bytes);
  } catch {
    return undefined;
  }
};

const appsMajor = (range: string | undefined): number | undefined => {
  if (range === undefined) return undefined;
  const major = /^[\^~>=v\s]*(\d+)/u.exec(range)?.[1];
  return major === undefined ? undefined : Number(major);
};

const ignoredSourceEntries = new Set([".git", "node_modules", ".DS_Store"]);
const servedAsIsPrefixes = ["ui/public/", "ui/dist/"];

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

const resolveDirectoryPath = Effect.fn(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const asPath = yield* Effect.sync(() => {
    try {
      return fileURLToPath(directory);
    } catch {
      return directory;
    }
  });
  const resolved = path.resolve(yield* fs.realPath(asPath));
  const info = yield* fs.stat(resolved);
  if (info.type !== "Directory") {
    return yield* new AppSourceInvalid({
      message: `Executor app directory ${directory} is not a directory`,
      directory,
    });
  }
  return resolved;
});

const readDirectorySource = Effect.fn(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* resolveDirectoryPath(directory);
  const found: Array<ReadonlyArray<string>> = [];
  const pending: Array<ReadonlyArray<string>> = [[]];
  while (pending.length > 0) {
    const segments = pending.pop();
    if (segments === undefined) continue;
    const entries = yield* fs.readDirectoryEntries(path.join(root, ...segments));
    for (const entry of entries) {
      if (ignoredSourceEntries.has(entry.name)) continue;
      const relative = [...segments, entry.name];
      if (entry.type === "Directory") {
        pending.push(relative);
        continue;
      }
      if (entry.type === "SymbolicLink") {
        return yield* new AppSourceInvalid({
          message: `Executor app directory ${directory} contains symbolic link ${relative.join("/")}`,
          directory,
        });
      }
      if (entry.type !== "File") {
        return yield* new AppSourceInvalid({
          message: `Executor app directory ${directory} contains unsupported entry ${relative.join("/")} (${entry.type})`,
          directory,
        });
      }
      found.push(relative);
    }
  }
  found.sort((left, right) => left.join("/").localeCompare(right.join("/")));

  const files = yield* Effect.forEach(
    found,
    (segments) =>
      Effect.gen(function* () {
        const relative = segments.join("/");
        const bytes = yield* fs.readFile(path.join(root, ...segments));
        const text = decodeUtf8(bytes);
        if (servedAsIsPrefixes.some((prefix) => relative.startsWith(prefix))) {
          return text === undefined
            ? ({
                path: relative,
                content: Buffer.from(bytes).toString("base64"),
                encoding: "base64",
              } as const)
            : { path: relative, content: text };
        }
        if (text === undefined) {
          return yield* new AppSourceInvalid({
            message: `Executor app source file ${relative} is not UTF-8 text; only files under ui/public/ and ui/dist/ may be binary`,
            directory,
          });
        }
        return { path: relative, content: text };
      }),
    { concurrency: 16 },
  );

  const index = files.find((file) => file.path === "index.ts");
  const manifestFile = files.find((file) => file.path === "package.json");
  if (index === undefined || manifestFile === undefined) {
    return yield* new AppSourceInvalid({
      message: `Executor app directory ${directory} must have a root index.ts and package.json`,
      directory,
    });
  }
  const manifest = yield* Schema.decodeEffect(AppManifest)(manifestFile.content).pipe(
    Effect.mapError(
      () =>
        new AppSourceInvalid({
          message: `Executor app directory ${directory} has an invalid package.json`,
          directory,
        }),
    ),
  );
  const major = appsMajor(manifest.dependencies?.apps);
  if (major === undefined || major < 2) {
    return yield* new AppSourceInvalid({
      message: `Executor app directory ${directory} package.json must declare dependencies.apps 2 or later`,
      directory,
    });
  }
  return files satisfies ReadonlyArray<SourceFile>;
});

const sourceFiles = Effect.fn(function* (props: AppProps) {
  if (props.directory !== undefined) return yield* readDirectorySource(props.directory);
  return yield* bundleSource(props.main);
});

const blobId = (bytes: Uint8Array) =>
  crypto.createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");

const sourceBytes = (file: SourceFile) =>
  "encoding" in file ? Buffer.from(file.content, "base64") : new TextEncoder().encode(file.content);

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
    desired.every((file) => live.get(file.path) === blobId(sourceBytes(file)))
  );
};

const activeId = (app: ActiveApp) => app.hostDeployment ?? app.activeVersion ?? null;

const toAttrs = (app: ActiveApp) => ({
  appId: app.id,
  name: app.name,
  version: activeId(app),
});

const appFormat = (app: ActiveApp): AppFormat | undefined =>
  app.hostDeployment != null ? "apps2" : app.activeVersion != null ? "today" : undefined;

const desiredFormat = (props: AppProps): AppFormat =>
  props.directory !== undefined ? "apps2" : "today";

export const AppProvider = () =>
  Provider.effect(
    App,
    Effect.gen(function* () {
      const apps = yield* makeApps;
      const getAppSource = yield* Executor.getAppSource;
      const deployNewApp = yield* Executor.deployNewApp;
      const deployApp = yield* Executor.deployApp;

      const isDeployed = Effect.fn(function* (app: ActiveApp, files: ReadonlyArray<SourceFile>) {
        if (activeId(app) === null) return false;
        const organization = yield* apps.organization;
        const source = yield* getAppSource({
          organization,
          app: app.id,
          ...(app.hostDeployment != null ? { deployment: app.hostDeployment } : {}),
        });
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
          const live = appFormat(app);
          if (live !== undefined && live !== desiredFormat(news)) {
            return { action: "replace", deleteFirst: true } as const;
          }
          const files = yield* sourceFiles(news);
          const deployed = yield* isDeployed(app, files);
          return deployed ? ({ action: "noop" } as const) : ({ action: "update" } as const);
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const organization = yield* apps.organization;
          const name = news.name ?? id;
          const files = yield* sourceFiles(news);
          const observed = yield* apps.observe(output?.appId, name);
          if (observed === undefined) {
            const created = yield* deployNewApp({ organization, name, files: [...files] });
            return toAttrs(created);
          }
          const live = appFormat(observed);
          const desired = desiredFormat(news);
          if (live !== undefined && live !== desired) {
            return yield* new AppFormatMismatch({
              message: `Executor app ${observed.name} (${observed.id}) is in the ${live} format and cannot be changed to ${desired} in place; create a new app or change its name`,
              appId: observed.id,
              live,
              desired,
            });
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
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          const owned = output === undefined ? undefined : yield* apps.byId(output.appId);
          if (owned !== undefined) return toAttrs(owned);
          const named = yield* apps.byName(olds?.name ?? id);
          if (named === undefined) return undefined;
          if (previous !== undefined && previous.appId === named.id) return toAttrs(named);
          return Unowned(toAttrs(named));
        }),
      };
    }),
  );
