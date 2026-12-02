import * as Executor from "@distilled.cloud/executor";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { makeApps, type ListedApp } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface CatalogAppProps {
  /**
   * Catalog entry id, such as `"linear"`, as `organization.catalog` lists it.
   * Changing it replaces the app.
   */
  entry: string;
  /**
   * App name in the Executor organization. Changing it replaces the app.
   * @default the logical id
   */
  name?: string;
}

export type CatalogApp = Resource<
  "Executor.CatalogApp",
  CatalogAppProps,
  {
    /** App id, `app_…`. */
    appId: string;
    /** App name in the Executor organization. */
    name: string;
    /** Active version id. */
    version: string | null;
  },
  never,
  Providers
>;

/**
 * An Executor app installed as a copy of a catalog entry. The copy keeps the
 * source it was installed with; Executor does not move it to newer catalog
 * source.
 *
 * An app that already has the name is adopted only with `--adopt` or
 * `adopt(true)`, and only when it was installed from the same entry.
 *
 * @example
 * ```typescript
 * export const linear = Executor.CatalogApp("linear", { entry: "linear" });
 * ```
 *
 * @resource
 * @product CatalogApp
 */
export const CatalogApp = Resource<CatalogApp>("Executor.CatalogApp");

export class CatalogAppEntryMismatch extends Data.TaggedError("CatalogAppEntryMismatch")<{
  readonly message: string;
  readonly appId: string;
  readonly entry: string;
  readonly installedFrom: string | undefined;
}> {}

const installedEntry = (app: ListedApp) => {
  const reference = app.copiedFrom?.reference;
  if (reference === undefined) return undefined;
  const match = /\/apps\/([^/?#]+)\.json(?:[?#].*)?$/.exec(reference);
  return match === null ? undefined : decodeURIComponent(match[1]);
};

const toAttrs = (app: Pick<ListedApp, "id" | "name" | "activeVersion">) => ({
  appId: app.id,
  name: app.name,
  version: app.activeVersion ?? null,
});

export const CatalogAppProvider = () =>
  Provider.effect(
    CatalogApp,
    Effect.gen(function* () {
      const apps = yield* makeApps;
      const installApp = yield* Executor.installApp;

      return {
        stables: ["appId"],
        list: () =>
          Effect.map(apps.list, (all) =>
            all.filter((app) => installedEntry(app) !== undefined).map(toAttrs),
          ),
        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news) || output === undefined) return undefined;
          if (
            (news.name ?? id) !== output.name ||
            (olds !== undefined && news.entry !== olds.entry)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const name = news.name ?? id;
          const observed = yield* apps.observe(output?.appId, name);
          if (observed === undefined) {
            const organization = yield* apps.organization;
            const installed = yield* installApp({ organization, entry: news.entry, name });
            return toAttrs(installed);
          }
          const installedFrom = installedEntry(observed);
          if (installedFrom !== news.entry) {
            return yield* new CatalogAppEntryMismatch({
              message: `Executor app ${observed.name} (${observed.id}) was not installed from catalog entry ${news.entry}`,
              appId: observed.id,
              entry: news.entry,
              installedFrom,
            });
          }
          return toAttrs(observed);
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
