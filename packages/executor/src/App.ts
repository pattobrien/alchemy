import type { InputProps } from "alchemy/Input";
import type {} from "alchemy/Phase";
import type { App as Definition, AppDefinition, AppRequirements } from "apps";
import * as Effect from "effect/Effect";
import type { AppProps, AppResource } from "./AppResource.ts";
import type { Providers } from "./Providers.ts";

/**
 * A deployed `Executor.App`. `Requirements` is what its `defineApp`
 * declared, when the app was declared with its definition, so
 * `Executor.Account` knows its account slots.
 */
export type App<Requirements extends AppRequirements = AppRequirements> = AppResource & {
  readonly "~requirements"?: Requirements;
};

/**
 * An Executor app deployed from local source. `main` is bundled into a single
 * `index.ts` next to a `package.json` that pins `apps` to the version
 * installed for `main`. A deploy whose files match the active version is
 * skipped, so an unchanged app keeps its version.
 *
 * An app that already has the name is adopted only with `--adopt` or
 * `adopt(true)`. Changing `name` renames the app in place.
 *
 * ### Declaring an app
 * **Example:** An app that declares itself
 * ```typescript
 * // github.app.ts
 * export default Executor.App(
 *   "github",
 *   { main: import.meta.url },
 *   defineApp({ user: { accounts: { identities } } }, async ({ user }) => ({ tools })),
 * );
 * ```
 *
 * The module's default export is the resource to a stack and the app to
 * Executor: in the bundle Executor runs, the call is the `defineApp` result
 * and nothing of Alchemy remains.
 *
 * **Example:** Deploy it from a stack
 * ```typescript
 * import github from "./github.app.ts";
 *
 * const app = yield* github;
 * ```
 *
 * **Example:** An app module that knows nothing of Alchemy
 * ```typescript
 * yield* Executor.App("slack", { main: "./slack.app.ts" });
 * ```
 *
 * ### Choosing the instance
 * **Example:** Deploy to an instance the stack runs
 * ```typescript
 * const executor = yield* Executor.Instance("executor", { url: service.url });
 * yield* Executor.App("slack", { executor, main: "./slack.app.ts" });
 * ```
 *
 * **Example:** Deploy self-declaring apps to it
 * ```typescript
 * yield* Effect.all([github, slack]).pipe(Executor.on(executor));
 * ```
 *
 * A self-declaring module names no instance, because the instance would end
 * up in its bundle. Without an instance, an app deploys to the one the
 * Executor credentials name.
 *
 * @resource
 * @product App
 */
export function App<
  const Requirements extends AppRequirements,
  Def extends AppDefinition<Requirements>,
>(
  id: string,
  props: AppDeclaration,
  definition: Definition<Requirements, Def>,
): Effect.Effect<App<Requirements>, never, Providers> & Definition<Requirements, Def>;
export function App(id: string, props: AppInput): Effect.Effect<App, never, Providers>;
export function App(id: string, props: AppInput, definition?: unknown): unknown {
  return globalThis.__ALCHEMY_RUNTIME__
    ? definition
    : Effect.flatMap(
        Effect.promise(() => import("./AppResource.ts")),
        (module) => module.declareApp(id, props),
      );
}

type AppInput = InputProps<AppProps>;

/** What a self-declaring app module passes: its own `import.meta.url`, and a name. */
export type AppDeclaration = Pick<AppProps, "main" | "name">;
