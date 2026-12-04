import type * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { DevboxNotReturned } from "./Devbox.ts";
import type { DevboxBlueprint } from "./DevboxBlueprint.ts";
import type {
  CreateDevboxInput,
  DevboxLabelReserved,
  DevboxNotOwned,
  DevboxStartTimedOut,
  DevboxSummary,
  NamespaceDevbox,
} from "./DevboxClient.ts";

/** `list` filters: labels the devboxes must carry, next to the binding's own. */
export interface ListDevboxesInput {
  readonly labels?: Record<string, string>;
}

export interface CreateDevboxClient {
  /**
   * A short id of this binding's owner (stack, stage, host and binding),
   * stable across requests and deploys. Devbox names are unique across the
   * Namespace account, so callers name devboxes with it.
   */
  readonly ownerId: Effect.Effect<string, never, RuntimeContext>;
  /**
   * Creates a devbox from the binding's blueprint and waits until it is
   * ready. A devbox whose start fails is expired.
   */
  create(
    input: CreateDevboxInput,
  ): Effect.Effect<
    NamespaceDevbox,
    | privateDevbox.CreateFromBlueprintError
    | privateDevbox.UpdateError
    | privateDevbox.ActivateError
    | DevboxNotReturned
    | DevboxLabelReserved
    | DevboxStartTimedOut,
    RuntimeContext
  >;
  /** The devbox with this name, if this binding created it; `undefined` when there is none. */
  get(
    name: string,
  ): Effect.Effect<
    NamespaceDevbox | undefined,
    privateDevbox.FetchError | DevboxNotOwned,
    RuntimeContext
  >;
  /** The devboxes this binding created, optionally filtered by more labels. */
  list(
    input?: ListDevboxesInput,
  ): Effect.Effect<
    ReadonlyArray<DevboxSummary>,
    privateDevbox.ListError | DevboxLabelReserved,
    RuntimeContext
  >;
  /** Expires a devbox this binding created. Expiring a missing one succeeds. */
  expire(
    name: string,
  ): Effect.Effect<
    void,
    privateDevbox.FetchError | privateDevbox.ExpireError | DevboxNotOwned,
    RuntimeContext
  >;
}

/**
 * Create, find and expire Namespace devboxes at runtime from a
 * {@link DevboxBlueprint}, from a Worker or any other host. Each devbox
 * comes back as a {@link NamespaceDevbox}: commands, processes, files,
 * terminals and ports over Namespace's `RunCommand` API, plus stop, activate
 * and fork.
 *
 * The binding holds every devbox's own workload token to
 * `ACCESS_LEVEL_RESTRICTED`. Commands run as the devbox user: `devbox` on
 * Linux, and the logged-in user in the GUI session on macOS, so GUI work
 * such as `screencapture` works.
 *
 * The host gets two revokable tokens. Its control token goes only to
 * Namespace's API, with `devbox` `activate`, `create`, `expire`, `fetch`,
 * `list` and `update`, `instance` `exec` and `get`, `instance/ingress`
 * `register` and `list`, and `volume/persistent` `describe` and `list`
 * (forks). Its ingress token holds
 * only `ingress` `access` and is the one credential a devbox sees.
 * `instance` `exec` is on every instance in the tenant, because Namespace
 * scopes it only by instance id and a devbox gets a new one on every
 * activation; the host runs every command through it. `ingress` `access` is
 * tenant-wide for the same reason. There is no federated path for a
 * Cloudflare Worker: Namespace exchanges OIDC tokens through trust
 * relationships (`createTrustRelationship`, `issueTenantTokenWithOIDC` in
 * the SDK), and a Worker issues none, so the tokens are keys bound as
 * secrets.
 *
 * Devboxes carry the `alchemy.stack`, `alchemy.stage` and `alchemy.id`
 * labels of the host and an `alchemy.binding` label. `get`, `list` and
 * `expire` act only on those, and destroying the binding expires them.
 *
 * ### Devbox per Task
 * **Example:** Run a command in a fresh devbox and expire it
 * ```typescript
 * const devboxes = yield* NamespaceLabs.CreateDevbox(Blueprint);
 * return {
 *   fetch: Effect.gen(function* () {
 *     const box = yield* Effect.acquireRelease(
 *       devboxes.create({ name: "task-1", idleTimeout: "10 minutes" }),
 *       (box) => Effect.ignore(box.expire()),
 *     );
 *     return yield* HttpServerResponse.json(yield* box.exec("uname -a"));
 *   }),
 * };
 * ```
 *
 * ### Suspending a Devbox
 * **Example:** Stop it and resume it later
 * ```typescript
 * yield* box.stop();
 * yield* box.activate();
 * ```
 *
 * @binding
 * @product Devbox
 */
export interface CreateDevbox extends Binding.Service<
  CreateDevbox,
  "NamespaceLabs.CreateDevbox",
  (blueprint: DevboxBlueprint) => Effect.Effect<CreateDevboxClient>
> {}

export const CreateDevbox = Binding.Service<CreateDevbox>("NamespaceLabs.CreateDevbox");
