import * as Executor from "@distilled.cloud/executor";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { InputProps } from "alchemy/Input";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { type InstanceAttributes, onTarget } from "./Instance.ts";
import { type Instance, isOn, makeInstances } from "./internal.ts";
import type { Providers } from "./Providers.ts";

type ListedApp = Executor.ListAppsResponse[number];

export interface CatalogAppProps {
  /**
   * The instance to install on, as `Executor.Instance` returns it.
   * @default the instance `Executor.on` names, else the one the Executor
   * credentials name with `EXECUTOR_URL`
   */
  executor?: InstanceAttributes;
  /**
   * Catalog entry id, such as `"linear"`, as `organization.catalog` lists it.
   * Changing it replaces the app.
   */
  entry: string;
  /**
   * App name in the Executor organization. Changing it renames the app, which
   * keeps its id, accounts and data and changes its tool namespace.
   * @default the logical id
   */
  name?: string;
}

export interface CatalogAppAttributes {
  /** App id, `app_…`. */
  appId: string;
  /** App name in the Executor organization. */
  name: string;
  /** Active version id. */
  version: string | null;
  /** Origin of the instance the app is on. */
  url: string;
}

export type CatalogApp = Resource<
  "Executor.CatalogApp",
  CatalogAppProps,
  CatalogAppAttributes,
  never,
  Providers
>;

const CatalogAppResource = Resource<CatalogApp>("Executor.CatalogApp");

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
export const CatalogApp = Object.assign(
  onTarget((id: string, props: InputProps<CatalogAppProps>) => CatalogAppResource(id, props)),
  CatalogAppResource,
);

export class CatalogAppEntryMismatch extends Data.TaggedError("CatalogAppEntryMismatch")<{
  readonly message: string;
  readonly appId: string;
  readonly entry: string;
  readonly installedFrom: string | undefined;
}> {}

const installedEntry = (app: Pick<ListedApp, "copiedFrom">) => {
  const reference = app.copiedFrom?.reference;
  if (reference === undefined) return undefined;
  const match = /\/apps\/([^/?#]+)\.json(?:[?#].*)?$/.exec(reference);
  return match === null ? undefined : decodeURIComponent(match[1]);
};

const toAttrs = (
  instance: Instance,
  app: Pick<ListedApp, "id" | "name" | "activeVersion">,
): CatalogAppAttributes => ({
  appId: app.id,
  name: app.name,
  version: app.activeVersion ?? null,
  url: instance.url,
});

export const CatalogAppProvider = () =>
  Provider.effect(
    CatalogAppResource,
    Effect.gen(function* () {
      const instances = yield* makeInstances;

      return {
        stables: ["appId"],
        list: () =>
          Effect.gen(function* () {
            const instance = yield* instances.of(undefined);
            const apps = yield* instance.apps.list;
            return apps
              .filter((app) => installedEntry(app) !== undefined)
              .map((app) => toAttrs(instance, app));
          }),
        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news) || output === undefined) return undefined;
          const instance = yield* instances.of(news.executor);
          if (!isOn(output, instance) || (olds !== undefined && news.entry !== olds.entry)) {
            return { action: "replace" } as const;
          }
          const app = yield* instance.apps.byId(output.appId);
          return app === undefined || app.name !== (news.name ?? id) || output.url === undefined
            ? ({ action: "update" } as const)
            : ({ action: "noop" } as const);
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const instance = yield* instances.of(news.executor);
          const name = news.name ?? id;

          const observed = yield* instance.apps.observe(
            output !== undefined && isOn(output, instance) ? output.appId : undefined,
            name,
          );
          if (observed === undefined) {
            const installed = yield* instance.run(
              Executor.installApp({
                organization: instance.organization,
                entry: news.entry,
                name,
              }),
            );
            return toAttrs(instance, installed);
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

          const named =
            observed.name === name ? observed : yield* instance.apps.rename(observed.id, name);
          return toAttrs(instance, named);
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
