import {
  createBlueprint,
  expireBlueprint,
  fetchBlueprint,
  updateBlueprint,
  type AccessMode,
  type BlueprintSpecEnvVar,
  type BlueprintSpecSessionSpec,
  type CreateBlueprintRequestExperimental,
  type DevboxBlueprint as DevboxBlueprintRecord,
  type DevboxTemplateSpec,
  type DevboxTemplateSpecExperimental,
  type DevboxTemplateSpecInstanceSpec,
  type DevboxTemplateSpecType,
  type EphemeralSpec,
  type Features,
  type Integrations,
  type NetworkPolicySpec,
  type PersistenceMode,
  type PortSpec,
  type ServiceSpec,
  type VersionControlSpec,
  type WorkloadTokenSpec,
} from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import { OwnedBySomeoneElse, unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { accessLevelOf, covers, resolveDevboxBindings } from "./internal/DevboxBindings.ts";
import type { Providers } from "./Providers.ts";

export interface DevboxBlueprintProps {
  /**
   * Blueprint name: 1-63 letters, digits or hyphens, not starting or ending
   * with a hyphen. `devbox create --blueprint <name>` and
   * {@link Devbox} `blueprint` refer to it. Changing it replaces the blueprint.
   */
  name: string;

  /**
   * Human-readable description.
   */
  description?: string;

  /**
   * Machine shape and, for Linux, the image: `{ shape, linux: { imageName } }`.
   */
  instance?: DevboxTemplateSpecInstanceSpec;

  /**
   * Site the devboxes run in, such as `iad`. `privateDevbox.metadata` lists
   * the sites and their platforms.
   */
  site?: string;

  /**
   * Marks devboxes from this blueprint ephemeral and sets how long a stopped
   * one is kept, as a duration like `"3600s"`.
   */
  ephemeral?: EphemeralSpec;

  /**
   * Repository to check out into the workspace.
   */
  versionControl?: VersionControlSpec;

  /**
   * Environment variables, by value or from a tenant secret.
   */
  environment?: BlueprintSpecEnvVar[];

  /**
   * Minimum time a devbox stays up after it was last busy, as a duration
   * like `"300s"`. Removing it keeps the current value.
   */
  busyEnsureMinimumDuration?: string;

  /**
   * Tailscale and Claude integrations.
   */
  integrations?: Integrations;

  /**
   * Egress policy.
   */
  networkPolicy?: NetworkPolicySpec;

  /**
   * Persistent volume size in gigabytes.
   */
  volumeSizeGb?: number;

  /**
   * Who can use devboxes from this blueprint: `USER_PRIVATE` or `TENANT_WIDE`.
   */
  accessMode: AccessMode | (string & {});

  /**
   * Devbox features to enable. An empty `enabled` list disables all of them.
   */
  features?: Features;

  /**
   * Ports to forward or expose as HTTP ingress.
   */
  ports?: PortSpec[];

  /**
   * `TYPE_GENERAL`, or a managed type for Claude, Cursor or Devin.
   */
  type?: DevboxTemplateSpecType | (string & {});

  /**
   * Terminal sessions started in every devbox.
   */
  sessions?: BlueprintSpecSessionSpec[];

  /**
   * Script run once when a devbox is first initialized.
   */
  initScript?: string;

  /**
   * `PERSISTENCE_MODE_WORKSPACE` or `PERSISTENCE_MODE_WHOLE_SYSTEM`.
   */
  persistenceMode?: PersistenceMode | (string & {});

  /**
   * Long-running services started in every devbox. Bindings add theirs
   * after these.
   */
  services?: ServiceSpec[];

  /**
   * Devin, Cursor and Claude environment settings.
   */
  experimental?: DevboxTemplateSpecExperimental;

  /**
   * What the token at `/var/run/nsc/token.json` in every devbox may do.
   * `ACCESS_LEVEL_RESTRICTED` lets it only extend instances. Unset, a
   * binding's level applies, and without one the blueprint stores none.
   */
  workloadToken?: WorkloadTokenSpec;

  /**
   * Integration credentials. Namespace stores them in the tenant vault and
   * never returns them, so they are sent with every create and update and
   * cannot be diffed.
   */
  credentials?: CreateBlueprintRequestExperimental;
}

/**
 * What a binding asks of every devbox made from a blueprint, or of one
 * devbox.
 */
export interface DevboxBindingContract {
  /** Services a binding needs running in every devbox. */
  services?: ServiceSpec[];
  /** The access level a binding needs the devbox's own token held to. */
  workloadToken?: WorkloadTokenSpec;
}

export { DevboxServiceConflict, DevboxWorkloadTokenUnknown } from "./internal/DevboxBindings.ts";

/** Namespace answered a blueprint create or update without the blueprint. */
export class DevboxBlueprintNotReturned extends Data.TaggedError(
  "NamespaceLabs.DevboxBlueprintNotReturned",
)<{
  readonly blueprint: string;
}> {
  override get message() {
    return `Namespace returned no blueprint for ${this.blueprint}`;
  }
}

export interface DevboxBlueprintAttributes {
  /**
   * Server-assigned blueprint id, the `blueprintId` of
   * `privateDevbox.createFromBlueprint`.
   */
  id: string;

  /**
   * Blueprint name.
   */
  name: string;

  /**
   * Version, incremented on every update.
   */
  version?: string;

  createdAt?: string;
  updatedAt?: string;
  description?: string;
  instance?: DevboxTemplateSpecInstanceSpec;
  site?: string;
  ephemeral?: EphemeralSpec;
  versionControl?: VersionControlSpec;
  environment?: BlueprintSpecEnvVar[];
  busyEnsureMinimumDuration?: string;
  integrations?: Integrations;
  networkPolicy?: NetworkPolicySpec;
  volumeSizeGb?: number;
  accessMode?: AccessMode | (string & {});
  features?: Features;
  ports?: PortSpec[];
  type?: DevboxTemplateSpecType | (string & {});
  sessions?: BlueprintSpecSessionSpec[];
  initScript?: string;
  persistenceMode?: PersistenceMode | (string & {});
  /**
   * Services as Namespace holds them: the props' followed by the bindings'.
   */
  services?: ServiceSpec[];
  experimental?: DevboxTemplateSpecExperimental;
  workloadToken?: WorkloadTokenSpec;
}

export interface DevboxBlueprint extends Resource<
  "NamespaceLabs.DevboxBlueprint",
  DevboxBlueprintProps,
  DevboxBlueprintAttributes,
  DevboxBindingContract,
  Providers
> {}

/**
 * A Namespace devbox blueprint: the shape, image, volume, repository and
 * integrations every devbox created from it starts with.
 *
 * Everything but `name` updates in place, and each update sends the whole
 * spec, so removing a prop clears it. Devboxes copy the blueprint when they are created and never see
 * later changes. Bindings add services and a workload token through
 * {@link DevboxBindingContract}; a change in them updates the blueprint in
 * place.
 *
 * Namespace stores nothing on a blueprint that could mark Alchemy as its
 * owner, so Alchemy owns only the blueprint id it recorded. A blueprint
 * with the same name and another id is never taken over silently: a deploy
 * refuses it, destroy leaves it alone, and a blueprint recreated under the
 * name out of band counts as foreign too. So does one whose create
 * succeeded before Alchemy could record it. Deploy with `adopt(true)` to
 * manage it.
 *
 * ### Creating a Blueprint
 * **Example:** macOS Agents
 * ```typescript
 * const agents = yield* NamespaceLabs.DevboxBlueprint("agents", {
 *   name: "macos-agents",
 *   description: "Apple Silicon boxes for coding agents",
 *   instance: {
 *     shape: { virtualCpu: 6, memoryMegabytes: 14336, machineArch: "arm64", os: "macos" },
 *   },
 *   site: "iad",
 *   volumeSizeGb: 150,
 *   accessMode: "TENANT_WIDE",
 *   busyEnsureMinimumDuration: "300s",
 * });
 *
 * yield* NamespaceLabs.Devbox("box", { blueprint: agents.id });
 * ```
 *
 * @resource
 * @product NamespaceLabs
 */
export const DevboxBlueprint = Resource<DevboxBlueprint>("NamespaceLabs.DevboxBlueprint");

const UNSET_WORKLOAD_TOKEN: WorkloadTokenSpec = { accessLevel: "ACCESS_LEVEL_UNSPECIFIED" };

const toSpec = (
  props: DevboxBlueprintProps,
  services: ServiceSpec[],
  workloadToken: WorkloadTokenSpec | undefined,
): DevboxTemplateSpec => ({
  name: props.name,
  description: props.description,
  instance: props.instance,
  site: props.site,
  ephemeral: props.ephemeral,
  versionControl: props.versionControl,
  environment: props.environment ?? [],
  busyEnsureMinimumDuration: props.busyEnsureMinimumDuration,
  integrations: props.integrations,
  networkPolicy: props.networkPolicy,
  volumeSizeGb: props.volumeSizeGb === undefined ? undefined : String(props.volumeSizeGb),
  accessMode: props.accessMode,
  features: props.features,
  ports: props.ports,
  type: props.type,
  sessions: props.sessions,
  initScript: props.initScript,
  persistenceMode: props.persistenceMode,
  services,
  experimental: props.experimental,
  workloadToken,
});

const isEmpty = (value: unknown) =>
  value === undefined || (Array.isArray(value) && value.length === 0);

const drifted = (desired: DevboxTemplateSpec, observed: DevboxTemplateSpec | undefined) =>
  accessLevelOf(desired.workloadToken) !== accessLevelOf(observed?.workloadToken) ||
  Object.entries(desired).some(([key, value]) => {
    if (key === "workloadToken") return false;
    const held: unknown = observed === undefined ? undefined : Reflect.get(observed, key);
    return isEmpty(value) ? !isEmpty(held) && value !== undefined : !covers(value, held);
  });

const toAttributes = (
  name: string,
  blueprint: DevboxBlueprintRecord,
): DevboxBlueprintAttributes => {
  const spec = blueprint.spec;
  return {
    id: blueprint.id,
    name,
    version: blueprint.version,
    createdAt: blueprint.createdAt,
    updatedAt: blueprint.updatedAt,
    description: spec?.description,
    instance: spec?.instance,
    site: spec?.site,
    ephemeral: spec?.ephemeral,
    versionControl: spec?.versionControl,
    environment: spec?.environment,
    busyEnsureMinimumDuration: spec?.busyEnsureMinimumDuration,
    integrations: spec?.integrations,
    networkPolicy: spec?.networkPolicy,
    volumeSizeGb: spec?.volumeSizeGb === undefined ? undefined : Number(spec.volumeSizeGb),
    accessMode: spec?.accessMode,
    features: spec?.features,
    ports: spec?.ports,
    type: spec?.type,
    sessions: spec?.sessions,
    initScript: spec?.initScript,
    persistenceMode: spec?.persistenceMode,
    services: spec?.services,
    experimental: spec?.experimental,
    workloadToken:
      accessLevelOf(spec?.workloadToken) === undefined ? undefined : spec?.workloadToken,
  };
};

const byName = (name: string) =>
  fetchBlueprint({ name }).pipe(
    Effect.map((response) => response.blueprint),
    Effect.catchTag("BlueprintNotFound", () => Effect.undefined),
  );

const returned = (name: string) => (response: { blueprint?: DevboxBlueprintRecord }) =>
  response.blueprint === undefined
    ? Effect.fail(new DevboxBlueprintNotReturned({ blueprint: name }))
    : Effect.succeed(response.blueprint);

export const DevboxBlueprintProvider = () =>
  Provider.succeed(DevboxBlueprint, {
    stables: ["id", "name"],

    nuke: { skip: true },

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return;
      if (news.name !== olds.name) return { action: "replace" } as const;
      if (output === undefined) return;
      const live = yield* byName(output.name);
      if (live?.id !== output.id) return { action: "replace" } as const;
    }),

    read: Effect.fn(function* ({ olds, output, previous }) {
      const name = output?.name ?? olds.name;
      const live = yield* byName(name);
      if (live === undefined) return undefined;
      const attributes = toAttributes(name, live);
      return output?.id === live.id
        ? attributes
        : unownedUnlessPrevious(attributes, previous, "id");
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output, bindings }) {
      const { services, workloadToken } = yield* resolveDevboxBindings(news, bindings);
      const desired = toSpec(news, services, workloadToken);

      const observed = yield* byName(news.name);
      if (observed === undefined) {
        const created = yield* createBlueprint({
          spec: desired,
          experimental: news.credentials,
        }).pipe(
          Effect.flatMap(returned(news.name)),
          Effect.asSome,
          Effect.catchTag("BlueprintAlreadyExists", () => Effect.succeedNone),
        );
        if (Option.isSome(created)) return toAttributes(news.name, created.value);
      }
      const live =
        observed ??
        (yield* byName(news.name).pipe(
          Effect.flatMap((raced) =>
            raced === undefined
              ? Effect.fail(new DevboxBlueprintNotReturned({ blueprint: news.name }))
              : Effect.succeed(raced),
          ),
        ));
      if (live.id !== output?.id) {
        return yield* new OwnedBySomeoneElse({
          message: `The devbox blueprint ${news.name} is ${live.id}, which this stack did not create.`,
          resourceType: DevboxBlueprint.Type,
          logicalId: id,
          physicalName: news.name,
        });
      }

      const blueprint =
        news.credentials !== undefined ||
        (olds !== undefined && !deepEqual(olds, news)) ||
        drifted(desired, live.spec)
          ? yield* updateBlueprint({
              id: live.id,
              spec: {
                ...toSpec(news, services, workloadToken ?? UNSET_WORKLOAD_TOKEN),
                busyEnsureMinimumDuration:
                  news.busyEnsureMinimumDuration ?? live.spec?.busyEnsureMinimumDuration,
              },
              experimental: news.credentials,
            }).pipe(Effect.flatMap(returned(news.name)))
          : live;
      return toAttributes(news.name, blueprint);
    }),

    delete: Effect.fn(function* ({ output }) {
      const live = yield* byName(output.name);
      if (live?.id === output.id) yield* expireBlueprint({ id: output.id });
    }),
  });
