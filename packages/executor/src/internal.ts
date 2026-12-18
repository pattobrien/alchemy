import * as Executor from "@distilled.cloud/executor";
import { check, Credentials } from "@distilled.cloud/executor/Credentials";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as Redacted from "effect/Redacted";
import { Access } from "./Credentials.ts";

export interface Target {
  readonly url: string;
  readonly organization: string;
  readonly headers?: Readonly<Record<string, Redacted.Redacted<string>>>;
}

export const makeInstances = Effect.gen(function* () {
  const ambient = yield* Credentials;
  const access = yield* Access;
  const http = yield* HttpClient.HttpClient;

  const runWith =
    (credentials: Credentials["Service"]) =>
    <A, E>(effect: Effect.Effect<A, E, Executor.ExecutorOpContext>) =>
      effect.pipe(
        Effect.provideService(Credentials, credentials),
        Effect.provideService(HttpClient.HttpClient, http),
      );

  const connect = Effect.fn(function* (
    url: string,
    headers: Target["headers"],
    organization: string | undefined,
  ) {
    const { apiKey } = yield* access;
    const config = yield* check({ apiKey, apiBaseUrl: url, headers: headers ?? {} });
    const run = runWith(Effect.succeed(config));
    return instance(
      config.apiBaseUrl,
      organization ?? (yield* run(Executor.getContext({}))).organization,
      run,
    );
  });

  const ambientInstance = yield* Effect.cached(
    Effect.gen(function* () {
      const config = yield* ambient;
      const run = runWith(ambient);
      const context = yield* run(Executor.getContext({}));
      return instance(config.apiBaseUrl, context.organization, run);
    }),
  );

  return {
    connect: (url: string, headers: Target["headers"]) => connect(url, headers, undefined),
    of: (target: Target | undefined) =>
      target === undefined
        ? ambientInstance
        : connect(target.url, target.headers, target.organization),
  };
});

const instance = (
  url: string,
  organization: string,
  run: <A, E>(effect: Effect.Effect<A, E, Executor.ExecutorOpContext>) => Effect.Effect<A, E>,
) => {
  const byId = (appId: string) =>
    run(Executor.getApp({ organization, app: appId })).pipe(
      Effect.catchTag("AppNotFound", () => Effect.succeed(undefined)),
    );
  const list = run(Executor.listApps({ organization }));
  const byName = (name: string) =>
    Effect.map(list, (apps) => apps.find((app) => app.name === name));
  return {
    url,
    organization,
    run,
    apps: {
      list,
      byId,
      byName,
      observe: Effect.fn(function* (appId: string | undefined, name: string) {
        const owned = appId === undefined ? undefined : yield* byId(appId);
        return owned ?? (yield* byName(name));
      }),
      rename: (appId: string, name: string) =>
        run(Executor.renameApp({ organization, app: appId, name })),
      remove: (appId: string) =>
        run(Executor.deleteApp({ organization, app: appId })).pipe(
          Effect.catchTags({
            NotFound: () => Effect.void,
            OrganizationForbidden: (forbidden) =>
              Effect.flatMap(byId(appId), (app) =>
                app === undefined ? Effect.void : Effect.fail(forbidden),
              ),
          }),
        ),
    },
  };
};

export type Instance = ReturnType<typeof instance>;

/**
 * State written before `url` was an attribute has none, and belongs to the
 * instance its resource names.
 */
export const isOn = (output: { readonly url?: string }, instance: Instance) =>
  output.url === undefined || output.url === instance.url;
