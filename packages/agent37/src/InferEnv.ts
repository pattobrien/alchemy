import type * as Effect from "effect/Effect";

/**
 * The `process.env` an async `Agent37.Sandbox` program sees: one string per
 * `env` entry of the declaration.
 *
 * @example
 * ```ts
 * // alchemy.run.ts
 * export const Api = Agent37.Sandbox("Api", { main: "./src/api.ts", env: { GREETING: "hi" } });
 * export type ApiEnv = Agent37.InferEnv<typeof Api>;
 *
 * // src/api.ts
 * import type { ApiEnv } from "../alchemy.run.ts";
 * const env = process.env as unknown as ApiEnv;
 * ```
 */
export type InferEnv<F> =
  F extends Effect.Effect<infer A, infer _E, infer _R>
    ? InferEnv<A>
    : F extends { readonly Props: { readonly env?: infer E } }
      ? InferEnvRecord<Exclude<E, undefined>>
      : InferEnvRecord<F>;

type InferEnvRecord<E> = {
  readonly [K in keyof E]: string;
};
