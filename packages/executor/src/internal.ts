import * as Executor from "@distilled.cloud/executor";
import * as Effect from "effect/Effect";

export type ListedApp = Executor.ListAppsResponse[number];

export const makeApps = Effect.gen(function* () {
  const getContext = yield* Executor.getContext;
  const listApps = yield* Executor.listApps;
  const deleteApp = yield* Executor.deleteApp;
  const getAppAuthoring = yield* Executor.getAppAuthoring;
  const organization = yield* Effect.cached(
    getContext({}).pipe(Effect.map((context) => context.organization)),
  );
  const list = Effect.flatMap(organization, (organization) => listApps({ organization }));
  return {
    organization,
    list,
    byId: (appId: string) => Effect.map(list, (apps) => apps.find((app) => app.id === appId)),
    byName: (name: string) => Effect.map(list, (apps) => apps.find((app) => app.name === name)),
    remove: (appId: string) =>
      Effect.gen(function* () {
        const org = yield* organization;
        const failure = yield* deleteApp({ organization: org, app: appId }).pipe(
          Effect.match({
            onSuccess: () => undefined,
            onFailure: (error) => error,
          }),
        );
        if (failure === undefined || failure._tag === "AppNotFound") return;
        if (failure._tag !== "OrganizationForbidden") return yield* failure;
        yield* getAppAuthoring({ organization: org, app: appId }).pipe(
          Effect.flatMap(() => Effect.fail(failure)),
          Effect.catchTag("AppNotFound", () => Effect.void),
        );
      }),
    observe: (appId: string | undefined, name: string) =>
      Effect.map(
        list,
        (apps) =>
          apps.find((app) => appId !== undefined && app.id === appId) ??
          apps.find((app) => app.name === name),
      ),
  };
});
