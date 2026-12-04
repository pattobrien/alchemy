import { Credentials, resolveConfig } from "@distilled.cloud/namespacelabs";
import * as Binding from "alchemy/Binding";
import type { Input } from "alchemy/Input";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import { RuntimeContext, sanitizeKey } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { RevokableToken, type Grant } from "../RevokableToken.ts";

/** A value a devbox binding binds into its host at deploy is missing at runtime. */
export class DevboxBindingValueMissing extends Data.TaggedError(
  "NamespaceLabs.DevboxBindingValueMissing",
)<{
  readonly key: string;
}> {
  override get message() {
    return `The host has no ${this.key}; deploy the stack again so the devbox binding can bind it`;
  }
}

/** A devbox binding was used outside a host. */
export class DevboxBindingHostMissing extends Data.TaggedError(
  "NamespaceLabs.DevboxBindingHostMissing",
)<{
  readonly binding: string;
}> {
  override get message() {
    return `${this.binding} binds into a host (a Worker, Lambda or other runtime); none is being deployed`;
  }
}

const HOST_KEYS = {
  ingressToken: "NSC_DEVBOX_INGRESS_TOKEN",
} as const;

/** The env key a binding's own values are bound under: `NSC_DEVBOX_<PURPOSE>_<NAME>`. */
export const bindingKey = (purpose: string, name: string) =>
  sanitizeKey(`NSC_DEVBOX_${purpose}_${name}`).toUpperCase();

/** Binds `output` into the host under `key`. Call only at deploy. */
export const bindValue = <A, Req>(key: string, output: Output.Output<A, Req>) =>
  Output.named(output, sanitizeKey(key)).asEffect().pipe(Effect.asVoid);

const read = Effect.fn(function* (key: string) {
  const runtime = yield* RuntimeContext;
  const value = yield* runtime.get<string | Redacted.Redacted<string>>(sanitizeKey(key));
  if (value === undefined) return yield* Effect.die(new DevboxBindingValueMissing({ key }));
  return value;
});

/** Reads a plain value bound at deploy. */
export const readValue = (key: string) =>
  Effect.map(read(key), (value) => (Redacted.isRedacted(value) ? Redacted.value(value) : value));

/** Reads a secret bound at deploy. */
export const readSecret = (key: string) =>
  Effect.map(read(key), (value) => (Redacted.isRedacted(value) ? value : Redacted.make(value)));

/** What a host holds to reach devboxes, read at runtime. */
export interface HostSecrets {
  readonly ingressToken: Redacted.Redacted<string>;
}

export const readHostSecrets = Effect.gen(function* () {
  return { ingressToken: yield* readSecret(HOST_KEYS.ingressToken) } satisfies HostSecrets;
});

/**
 * Runs Namespace API calls with the binding's control token, read from the
 * host's environment. The token goes only to Namespace's API hosts.
 */
export const authorizeWith =
  (controlKey: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const token = yield* readSecret(controlKey);
      return yield* effect.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(Credentials, Effect.succeed(resolveConfig({ token }))),
            FetchHttpClient.layer,
          ),
        ),
      );
    });

export type Authorize = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, Exclude<R, Credentials | HttpClient.HttpClient> | RuntimeContext>;

/**
 * Deploy only. Declares the ingress token every devbox binding on the
 * current host shares and the binding's control token with `grants`, and
 * binds both into the host as secrets.
 *
 * The ingress token holds only `ingress:[access]` on `*`: it is the one
 * credential a devbox sees, because Namespace forwards `x-nsc-ingress-auth`
 * to the backend. Namespace scopes `ingress:[access]` only by instance id,
 * and a devbox gets a new instance id on every activation while a revokable
 * token cannot mint another, so it cannot be narrowed to one devbox.
 */
export const makeHostBinder = Effect.gen(function* () {
  const Token = yield* RevokableToken;
  return Effect.fn(function* (input: {
    readonly binding: string;
    readonly controlKey: string;
    readonly controlTokenId: string;
    readonly grants: Input<Grant>[];
  }) {
    const host = yield* Binding.Host;
    if (host === undefined) {
      return yield* Effect.die(new DevboxBindingHostMissing({ binding: input.binding }));
    }
    const ingress = yield* Namespace.push(
      host.LogicalId,
      Token("DevboxIngressToken", {
        grants: [{ resourceType: "ingress", resourceId: "*", actions: ["access"] }],
        description: `alchemy ${host.LogicalId} devbox ingress`,
      }),
    );
    const control = yield* Namespace.push(
      host.LogicalId,
      Token(input.controlTokenId, {
        grants: input.grants,
        description: `alchemy ${host.LogicalId} ${input.binding}`,
      }),
    );
    yield* bindValue(HOST_KEYS.ingressToken, ingress.value);
    yield* bindValue(input.controlKey, control.value);
    return host;
  });
});

/** The workload token level every devbox a sandbox binding reaches is held to. */
export const RESTRICTED_WORKLOAD_TOKEN = { accessLevel: "ACCESS_LEVEL_RESTRICTED" } as const;

/** Labels as Namespace takes them. */
export const toLabelList = (labels: Record<string, string>) =>
  Object.entries(labels).map(([name, value]) => ({ name, value }));

/** Labels as Namespace returns them, as a record. */
export const labelsOf = (labels: ReadonlyArray<{ name?: string; value?: string }>) =>
  Object.fromEntries(
    labels.flatMap((label) =>
      label.name === undefined || label.value === undefined ? [] : [[label.name, label.value]],
    ),
  );
