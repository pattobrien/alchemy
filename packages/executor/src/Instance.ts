import * as Category from "@distilled.cloud/core/category";
import type { Input } from "alchemy/Input";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { makeInstances } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface InstanceProps {
  /** Base URL of the Executor instance, such as `https://executor.example.com`. */
  url: string;
  /**
   * Headers every request to the instance carries, such as a Cloudflare
   * Access service token's `CF-Access-Client-Id` and `CF-Access-Client-Secret`.
   */
  headers?: Record<string, Redacted.Redacted<string>>;
}

export interface InstanceAttributes {
  /** Origin of the instance. */
  url: string;
  /** Id of the organization the API key belongs to. */
  organization: string;
  /** Headers every request to the instance carries. */
  headers: Record<string, Redacted.Redacted<string>>;
}

export type Instance = Resource<
  "Executor.Instance",
  InstanceProps,
  InstanceAttributes,
  never,
  Providers
>;

/**
 * A running Executor instance that other Executor resources deploy to. It
 * creates nothing: it waits for the instance to answer, and reads the
 * organization of the API key. The API key comes from the Executor
 * credentials, `EXECUTOR_API_KEY` or the selected profile.
 *
 * ### Deploying to an instance
 * **Example:** An instance the same stack runs
 * ```typescript
 * const executor = yield* Executor.Instance("executor", { url: service.url });
 * yield* Executor.App("github", { executor, main: "./github.app.ts" });
 * ```
 *
 * A resource that reads the instance waits for it, so an app deploys after
 * the server that hosts it is up.
 *
 * ### Instances behind Cloudflare Access
 * **Example:** Send a service token with every request
 * ```typescript
 * const token = yield* Cloudflare.Access.ServiceToken("deploys", { name: "deploys" });
 * const executor = yield* Executor.Instance("executor", {
 *   url: "https://executor.example.com",
 *   headers: {
 *     "CF-Access-Client-Id": token.clientId,
 *     "CF-Access-Client-Secret": token.clientSecret,
 *   },
 * });
 * ```
 *
 * @resource
 * @product Instance
 */
export const Instance = Resource<Instance>("Executor.Instance");

/** The instance `on` names for the Executor resources declared under it. */
export class Target extends Context.Service<Target, Input<InstanceAttributes>>()(
  "Executor.Target",
) {}

/**
 * Deploy every Executor resource an Effect declares to `instance`, unless the
 * resource names its own with `executor`.
 *
 * @example
 * ```typescript
 * const executor = yield* Executor.Instance("executor", { url: service.url });
 * yield* Effect.all([github, slack]).pipe(Executor.on(executor));
 * ```
 */
export const on =
  (instance: Input<InstanceAttributes>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, Target, instance);

/** Declare `resource` on the instance `on` names, unless `props` names one. */
export const onTarget =
  <Props extends { executor?: Input<InstanceAttributes | undefined> }, A, E, R>(
    resource: (id: string, props: Props) => Effect.Effect<A, E, R>,
  ) =>
  (id: string, props: Props) =>
    Effect.serviceOption(Target).pipe(
      Effect.flatMap((target) =>
        resource(
          id,
          props.executor === undefined && Option.isSome(target)
            ? { ...props, executor: target.value }
            : props,
        ),
      ),
    );

/** How long a deploy waits for an instance that is still starting. */
const STARTUP = Duration.minutes(3);

const whileStarting = Schedule.spaced(Duration.seconds(2)).pipe(
  Schedule.upTo({ duration: STARTUP }),
);

export const InstanceProvider = () =>
  Provider.effect(
    Instance,
    Effect.gen(function* () {
      const instances = yield* makeInstances;

      return {
        reconcile: Effect.fn(function* ({ news }) {
          const instance = yield* instances.connect(news.url, news.headers).pipe(
            Effect.retry({
              while: (error) => Category.isTransientError(error) || Category.isServerError(error),
              schedule: whileStarting,
            }),
          );
          return {
            url: instance.url,
            organization: instance.organization,
            headers: news.headers ?? {},
          };
        }),
        delete: () => Effect.void,
        list: () => Effect.succeed([]),
      };
    }),
  );
