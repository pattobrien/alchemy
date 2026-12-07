/**
 * How Limrun bindings reach Limrun from any host.
 *
 * Limrun has no API to mint or scope an API key, and its access tokens last
 * at most four hours and can't be renewed. Limrun has workload identity
 * federation, and the SDK ships the token exchange, but the trust can only
 * be created in Limrun's console and these bindings do not use it yet. So
 * every binding binds the deployer's own organization-wide API key
 * into the host as a secret (`LIMRUN_API_KEY`), with the deployer's API
 * URLs (`LIMRUN_BASE_URL`, `LIMRUN_STS_BASE_URL`). The key stays
 * `Redacted` from the deployer's credentials to the host's env, and every
 * runtime call provides `Credentials` from it, so nothing reads
 * `process.env`. Hosts act with the whole organization's access.
 *
 * Bindings that create sandboxes at run time label them with the host's
 * `alchemy.stack` / `alchemy.stage` / `alchemy.id`, computed at deploy and
 * bound into the host (`bindOwnerLabels`). Destroying the stack does not
 * delete them.
 */
import { ConfigError } from "@distilled.cloud/core/errors";
import { Credentials } from "@distilled.cloud/limrun/Credentials";
import { orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ALCHEMY_LABEL_PREFIX } from "./internal/Ownership.ts";

/** The `alchemy.*` labels on sandboxes a host creates at run time. */
export type OwnerLabels = Readonly<Record<string, string>>;

export interface LimrunAuth {
  /** Runs a distilled control-plane call with the deployer's key and an HTTP client. */
  readonly authorize: <A, E>(
    effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E | ConfigError, RuntimeContext>;
}

const authorizeWith = (credentials: Layer.Layer<Credentials, ConfigError>): LimrunAuth => {
  const services = Layer.mergeAll(credentials, FetchHttpClient.layer);
  return { authorize: (effect) => effect.pipe(Effect.provide(services)) };
};

/**
 * Binds the deployer's API key and API URLs onto the host, and returns a
 * runtime accessor for them. The deployer's credentials are read when the
 * deploy resolves the bound values, never while the binding is built; a
 * deploy without Limrun credentials fails there with `CredentialsUnavailable`.
 * Without a host (a script) nothing is bound, and calls use the ambient
 * credentials, failing with `ConfigError` when there are none.
 */
export const bindLimrun = Effect.gen(function* () {
  const ambient = yield* Effect.serviceOption(Credentials);
  const deployer = Effect.fromOption(
    ambient,
    () =>
      new ConfigError({
        message: "No Limrun credentials: provide Limrun.providers() to the stack",
      }),
  );
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const host = yield* Binding.Host;
    if (host === undefined) return deployer.pipe(Layer.effect(Credentials), authorizeWith);
  }
  const config = Effect.flatten(deployer).pipe(orDieCredentialsUnavailable("Limrun"));
  const apiKey = yield* Output.named(
    config.pipe(
      Effect.map((resolved) => resolved.apiKey),
      Output.fromEffect,
    ),
    "LIMRUN_API_KEY",
  ).asEffect();
  const baseUrl = yield* Output.named(
    config.pipe(
      Effect.map((resolved) => resolved.baseUrl),
      Output.fromEffect,
    ),
    "LIMRUN_BASE_URL",
  ).asEffect();
  const stsBaseUrl = yield* Output.named(
    config.pipe(
      Effect.map((resolved) => resolved.stsBaseUrl),
      Output.fromEffect,
    ),
    "LIMRUN_STS_BASE_URL",
  ).asEffect();
  return Effect.all({ apiKey, baseUrl, stsBaseUrl }).pipe(
    Layer.succeed(Credentials),
    authorizeWith,
  );
});

const decodeOwnerLabels = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

/**
 * Binds the host's `alchemy.stack` / `alchemy.stage` / `alchemy.id` into
 * it, and returns them at run time for `create` to label what it makes.
 * Without a host (a script) there are none. Bound labels that don't decode
 * fail with `SchemaError`.
 */
export const bindOwnerLabels = Effect.gen(function* () {
  let labels: OwnerLabels = {};
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const host = yield* Binding.Host;
    if (host === undefined) return Effect.succeed(labels);
    const stack = yield* Effect.serviceOption(Stack);
    const stage = yield* Effect.serviceOption(Stage);
    if (Option.isSome(stack) && Option.isSome(stage)) {
      labels = {
        [`${ALCHEMY_LABEL_PREFIX}stack`]: stack.value.name,
        [`${ALCHEMY_LABEL_PREFIX}stage`]: stage.value,
        [`${ALCHEMY_LABEL_PREFIX}id`]: host.LogicalId,
      };
    }
  }
  const bound = yield* Output.named(
    Output.literal(JSON.stringify(labels)),
    "LIMRUN_OWNER_LABELS",
  ).asEffect();
  return Effect.flatMap(bound, decodeOwnerLabels);
});
