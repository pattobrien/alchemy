/**
 * How an Agent37 binding reaches Agent37 from its host.
 *
 * Agent37 mints API keys only in its dashboard, every key reaches the whole
 * workspace, and the platform signs no workload identity a host could
 * exchange. So a host's clients use the workspace key the stack deploys
 * with: {@link Bind} writes it into the host's environment as a `Redacted`
 * secret (`AGENT37_API_KEY`, beside `AGENT37_API_BASE_URL` and
 * `AGENT37_AGENT_BASE_URL`), and {@link withCredentials} reads it back when
 * the binding's layer is built. With no host (a script or a test) nothing is
 * bound, and calls use the deployer's credentials.
 *
 * Import it as a namespace. A binding resolves its operations with
 * {@link withCredentials} and gets its `bind` from {@link Bind} when its
 * layer is built, then binds behind its own `__ALCHEMY_RUNTIME__` guard:
 *
 * ```ts
 * Effect.gen(function* () {
 *   const exec = yield* Agent37Bindings.withCredentials(sandbox.execInstance);
 *   const bind = yield* Agent37Bindings.Bind;
 *   return Effect.fn(function* (box: Sandbox) {
 *     if (!globalThis.__ALCHEMY_RUNTIME__) {
 *       yield* bind`Agent37.ConnectSandbox(${box})`();
 *     }
 *     const sandboxId = yield* box.sandboxId;
 *     return (command: string) =>
 *       Effect.flatMap(sandboxId, (id) => exec({ id, command }));
 *   });
 * })
 * ```
 */
import {
  check,
  Credentials,
  CredentialsFromEnv,
  type Config,
} from "@distilled.cloud/agent37/Credentials";
import type { Checked } from "@distilled.cloud/core/config";
import { ConfigError } from "@distilled.cloud/core/errors";
import { orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

/** The host env vars {@link Bind} writes and {@link withCredentials} reads. */
export const CREDENTIALS_ENV = {
  apiKey: "AGENT37_API_KEY",
  apiBaseUrl: "AGENT37_API_BASE_URL",
  agentBaseUrl: "AGENT37_AGENT_BASE_URL",
} as const;

/** What an Agent37 binding attaches to its host. */
export interface HostBinding {
  /** Env vars the binding reads at runtime, beside the workspace key. */
  readonly env?: Record<string, unknown>;
}

/** The signature {@link Bind} yields. */
export type BindHost = (
  label: TemplateStringsArray,
  ...args: unknown[]
) => (data?: HostBinding) => Effect.Effect<void>;

type ResolveCredentials = Effect.Effect<Checked<Config>>;

const deployerCredentials = (ambient: Option.Option<ResolveCredentials>): ResolveCredentials =>
  Option.isSome(ambient)
    ? ambient.value
    : Effect.service(Credentials).pipe(
        Effect.provide(CredentialsFromEnv),
        Effect.flatten,
        orDieCredentialsUnavailable("Agent37"),
      );

/**
 * The `bind` for a binding's layer: yield it while the layer is built, then
 * call it from the returned function behind a literal
 * `if (!globalThis.__ALCHEMY_RUNTIME__)` so the bundler drops it. On a host
 * it writes the deployer's workspace key, kept `Redacted`, and its API
 * origins into the host's env, with `data.env`; with no host it does
 * nothing. Agent37 has no scoped keys, so every host gets the same
 * workspace-wide key.
 */
export const Bind: Effect.Effect<BindHost> = Effect.gen(function* () {
  if (globalThis.__ALCHEMY_RUNTIME__) return () => () => Effect.void;
  const ambient = yield* Effect.serviceOption(Credentials);
  return (_label: TemplateStringsArray, ..._args: unknown[]) =>
    Effect.fn("Agent37.bind")(function* (data: HostBinding = {}) {
      const host = yield* Binding.Host;
      if (host === undefined) return;
      const runtime = yield* CurrentRuntimeContext;
      if (runtime === undefined) return;
      const config = yield* deployerCredentials(ambient);
      yield* runtime.set(CREDENTIALS_ENV.apiKey, Output.literal(config.apiKey));
      yield* runtime.set(CREDENTIALS_ENV.apiBaseUrl, Output.literal(config.apiBaseUrl));
      yield* runtime.set(CREDENTIALS_ENV.agentBaseUrl, Output.literal(config.agentBaseUrl));
      for (const [name, value] of Object.entries(data.env ?? {})) {
        yield* runtime.set(name, Output.isOutput(value) ? value : Output.literal(value));
      }
    });
});

/**
 * The credentials the host's calls run with: the key {@link Bind} wrote into
 * the host, read once when the layer is built. A host without it (a sandbox
 * gateway building a binding it does not serve) builds fine and dies when
 * the binding is called.
 */
const hostCredentials: Effect.Effect<ResolveCredentials> = Effect.gen(function* () {
  const runtime = yield* CurrentRuntimeContext;
  if (globalThis.__ALCHEMY_RUNTIME__ && runtime !== undefined) {
    const apiKey = yield* runtime.get<string | Redacted.Redacted<string>>(CREDENTIALS_ENV.apiKey);
    const apiBaseUrl = yield* runtime.get<string>(CREDENTIALS_ENV.apiBaseUrl);
    const agentBaseUrl = yield* runtime.get<string>(CREDENTIALS_ENV.agentBaseUrl);
    const config: Effect.Effect<Config, ConfigError> =
      apiKey === undefined || apiBaseUrl === undefined || agentBaseUrl === undefined
        ? Effect.fail(
            new ConfigError({
              message: `This host has no Agent37 key: ${CREDENTIALS_ENV.apiKey} was not bound into it. Redeploy it with the binding.`,
            }),
          )
        : Effect.succeed({
            apiKey: Redacted.isRedacted(apiKey) ? apiKey : Redacted.make(apiKey),
            apiBaseUrl,
            agentBaseUrl,
          });
    return Effect.flatMap(config, check).pipe(orDieCredentialsUnavailable("Agent37"));
  }
  const ambient = yield* Effect.serviceOption(Credentials);
  return deployerCredentials(ambient);
});

/**
 * Resolve a distilled operation (or several, yielded in one `Effect.gen`) once when
 * the binding's layer is built: with the workspace key {@link Bind} wrote
 * into the host, or the deployer's credentials when there is no host. The
 * resolved operation needs nothing more from its caller.
 *
 * @example
 * ```ts
 * const ops = yield* Agent37Bindings.withCredentials(
 *   Effect.gen(function* () {
 *     return { exec: yield* sandbox.execInstance, get: yield* sandbox.getInstance };
 *   }),
 * );
 * ```
 */
export const withCredentials: <Op>(
  operation: Effect.Effect<Op, never, Credentials | HttpClient.HttpClient>,
) => Effect.Effect<Op> = Effect.fn(function* <Op>(
  operation: Effect.Effect<Op, never, Credentials | HttpClient.HttpClient>,
) {
  const credentials = yield* hostCredentials;
  return yield* operation.pipe(
    Effect.provide(Layer.mergeAll(Layer.succeed(Credentials, credentials), FetchHttpClient.layer)),
  );
});
