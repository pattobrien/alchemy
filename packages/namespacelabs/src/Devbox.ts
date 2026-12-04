import {
  create,
  createFromBlueprint,
  expire,
  fetch,
  list,
  listBlueprints,
  update,
  type AccessMode,
  type BlueprintSpecEnvVar,
  type BlueprintSpecSessionSpec,
  type DevBox,
  type EphemeralSpec,
  type Features,
  type HttpAccessMode,
  type InstanceShape,
  type Integrations,
  type Label,
  type NetworkPolicySpec,
  type PersistenceMode,
  type PortSpec,
  type ServiceSpec,
  type UpdateRequest,
  type VersionControlSpec,
  type WorkloadTokenSpec,
} from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import { OwnedBySomeoneElse, unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256Object } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { DevboxBindingContract, DevboxBlueprint } from "./DevboxBlueprint.ts";
import { accessLevelOf, covers, resolveDevboxBindings } from "./internal/DevboxBindings.ts";
import {
  ALCHEMY_LABEL_PREFIX,
  createInternalLabels,
  fromLabels,
  hasAlchemyLabels,
  isAlchemyLabelled,
  reservedLabelKeys,
  toLabels,
  userLabels,
} from "./Labels.ts";
import type { Providers } from "./Providers.ts";

export interface DevboxProps {
  /**
   * Devbox name, unique per user; the `devbox` CLI addresses the box by it.
   * Changing it replaces the devbox.
   *
   * @default a name derived from the logical id
   */
  name?: string;

  /**
   * The {@link DevboxBlueprint} to create from, or the id of an existing
   * one. The blueprint supplies every setting except `name`, `site`,
   * `accessMode`, `purpose` and `labels`; the other props are rejected at
   * plan time. Pass the resource to let a `ConnectDevbox` binding restrict
   * the blueprint's workload token. Changing the id replaces the devbox.
   */
  blueprint?: DevboxBlueprint | string;

  /**
   * Image reference. Exclusive with `imageName`.
   */
  image?: string;

  /**
   * Image name, resolved to a reference at creation. Exclusive with `image`.
   */
  imageName?: string;

  /**
   * Machine shape. Updates in place; the new shape applies on the next start.
   */
  shape?: InstanceShape;

  /**
   * Site the devbox runs in, such as `iad`.
   */
  site?: string;

  /**
   * Persistent volume size in gigabytes. Grows in place on the next restart;
   * shrinking replaces the devbox.
   */
  volumeSizeGb?: number;

  /**
   * Cache volume size in gigabytes.
   */
  cacheVolumeSizeGb?: number;

  /**
   * Repository to check out into the workspace.
   */
  versionControl?: VersionControlSpec;

  /**
   * Minimum time the devbox stays up after it was last busy, as a duration
   * like `"300s"`. Updates in place.
   */
  busyEnsureMinimumDuration?: string;

  /**
   * `USER_PRIVATE` or `TENANT_WIDE`.
   */
  accessMode?: AccessMode | (string & {});

  /**
   * Who may open the devbox's `devbox.so` URLs: `{ owner: {} }`,
   * `{ tenant: {} }` or `{ public: {} }`. Updates in place.
   */
  httpAccessMode?: HttpAccessMode;

  /**
   * Terminal sessions started with the devbox.
   */
  sessions?: BlueprintSpecSessionSpec[];

  /**
   * Tailscale and Claude integrations. Updates in place.
   */
  integrations?: Integrations;

  /**
   * Why the devbox exists, shown in the Namespace UI.
   */
  purpose?: string;

  /**
   * Marks the devbox ephemeral and sets how long it is kept after it stops.
   */
  ephemeral?: EphemeralSpec;

  /**
   * Run the devbox privileged. Updates in place on the next restart.
   */
  privileged?: boolean;

  /**
   * Environment variables merged over the image's.
   */
  environment?: BlueprintSpecEnvVar[];

  /**
   * Egress policy. Updates in place on the next restart.
   */
  networkPolicy?: NetworkPolicySpec;

  /**
   * Ports to forward or expose as HTTP ingress.
   */
  ports?: PortSpec[];

  /**
   * Labels on the devbox. Alchemy adds its ownership labels, so keys
   * starting with `alchemy.` or `alchemy::` are rejected.
   */
  labels?: Record<string, string>;

  /**
   * Script run once when the devbox is first initialized.
   */
  initScript?: string;

  /**
   * `PERSISTENCE_MODE_WORKSPACE` or `PERSISTENCE_MODE_WHOLE_SYSTEM`.
   */
  persistenceMode?: PersistenceMode | (string & {});

  /**
   * Long-running services started with the devbox. Bindings add theirs
   * after these. Namespace takes services only when it creates a devbox, so
   * changing them replaces it.
   */
  services?: ServiceSpec[];

  /**
   * What the token at `/var/run/nsc/token.json` in the devbox may do.
   * `ACCESS_LEVEL_RESTRICTED` lets it only extend instances. Unset, the
   * strictest level a binding asks for applies; with none, the devbox gets
   * Namespace's default token, which can list and fetch every devbox in the
   * tenant. Set at creation; changing it replaces the devbox.
   */
  workloadToken?: WorkloadTokenSpec;

  /**
   * Devbox features to enable.
   */
  features?: Features;

  /**
   * Start the devbox as soon as it is created.
   *
   * @default false
   */
  activate?: boolean;
}

export interface DevboxAttributes {
  /**
   * Server-assigned devbox id.
   */
  id: string;

  /**
   * Devbox name.
   */
  name: string;

  createdAt?: string;
  site?: string;
  imageRef?: string;
  shape?: InstanceShape;

  /**
   * Name of the persistent volume, `devbox-<id>`.
   */
  volumeName?: string;
  volumeSizeGb?: number;
  cacheVolumeSizeGb?: number;
  workspaceDir?: string;
  mainUser?: string;
  accessMode?: AccessMode | (string & {});
  httpAccessMode?: HttpAccessMode;
  busyEnsureMinimumDuration?: string;
  integrations?: Integrations;
  networkPolicy?: NetworkPolicySpec;
  versionControl?: VersionControlSpec;
  purpose?: string;
  ephemeral?: EphemeralSpec;

  /**
   * User labels, without Alchemy's ownership labels.
   */
  labels: Record<string, string>;

  /**
   * Compute instance the create started when `activate` was set. Every
   * later activation starts a new instance with a new id.
   */
  instanceId?: string;

  /**
   * Services the devbox was created with: its props' and its bindings', or
   * its blueprint's. Undefined for a devbox Alchemy did not create.
   */
  services?: ServiceSpec[];

  /**
   * The workload token level the devbox was created with.
   */
  workloadToken?: WorkloadTokenSpec;
}

export interface Devbox extends Resource<
  "NamespaceLabs.Devbox",
  DevboxProps,
  DevboxAttributes,
  DevboxBindingContract,
  Providers
> {}

/**
 * A Namespace devbox: a persistent development machine with its own volume
 * that starts on demand and stops when idle.
 *
 * Create one from a {@link DevboxBlueprint} with `blueprint`, or describe it in
 * full. Shape, idle time, integrations, volume growth, privilege, network
 * policy and HTTP access update in place; removing one of them leaves the
 * devbox's current value. Everything else replaces the devbox, which drops
 * its volume; with an explicit `name` the old devbox is expired first.
 * Alchemy labels the devbox it creates and refuses one with the same name
 * that it did not create unless deployed with `adopt(true)`.
 *
 * Bindings add services and a workload token through
 * {@link DevboxBindingContract}. Namespace takes both only when it creates
 * a devbox, so a binding that later needs a service or token the devbox
 * was not created with fails the deploy with `DevboxReplaceRequired`. That
 * includes a devbox Alchemy cannot confirm the services of, such as one
 * adopted or created by an older Alchemy. A devbox from a blueprint gets
 * both from the blueprint, and a binding that needs more fails with
 * `DevboxBlueprintMissingBinding` before anything is created: bind the
 * blueprint instead.
 *
 * ### Creating a Devbox from a Blueprint
 * **Example:** Agent Box
 * ```typescript
 * const box = yield* NamespaceLabs.Devbox("simlab", {
 *   name: "simlab-2",
 *   blueprint: agents,
 *   purpose: "iOS simulator lab",
 * });
 * ```
 *
 * ### Describing a Devbox in Full
 * **Example:** Linux Box with a Repository
 * ```typescript
 * yield* NamespaceLabs.Devbox("api", {
 *   imageName: "builtin:default",
 *   shape: { virtualCpu: 4, memoryMegabytes: 8192, machineArch: "amd64", os: "linux" },
 *   volumeSizeGb: 50,
 *   versionControl: { gitRepository: "github.com/acme/api" },
 *   busyEnsureMinimumDuration: "600s",
 * });
 * ```
 *
 * @resource
 * @product NamespaceLabs
 */
export const Devbox = Resource<Devbox>("NamespaceLabs.Devbox");

/** A Devbox with `blueprint` also set props the blueprint supplies. */
export class DevboxBlueprintConflict extends Data.TaggedError(
  "NamespaceLabs.DevboxBlueprintConflict",
)<{
  readonly message: string;
  readonly keys: ReadonlyArray<string>;
}> {}

/**
 * A binding needs a service or workload token the devbox was not created
 * with. Namespace sets both only at creation, so the devbox must be
 * replaced.
 */
export class DevboxReplaceRequired extends Data.TaggedError("NamespaceLabs.DevboxReplaceRequired")<{
  readonly devbox: string;
  readonly reason: string;
}> {
  override get message() {
    return `The devbox ${this.devbox} must be replaced: ${this.reason}. Namespace sets services and the workload token only when it creates a devbox.`;
  }
}

/**
 * A binding on a Devbox created from a blueprint needs a service or
 * workload token the blueprint does not give it. Bind the blueprint
 * instead.
 */
export class DevboxBlueprintMissingBinding extends Data.TaggedError(
  "NamespaceLabs.DevboxBlueprintMissingBinding",
)<{
  readonly devbox: string;
  readonly blueprint: string;
  readonly reason: string;
}> {
  override get message() {
    return `The devbox ${this.devbox} would be created from the blueprint ${this.blueprint}, which ${this.reason}. Bind the blueprint instead.`;
  }
}

/** The blueprint's id was not known when the devbox was reconciled. */
export class DevboxBlueprintUnresolved extends Data.TaggedError(
  "NamespaceLabs.DevboxBlueprintUnresolved",
)<{
  readonly devbox: string;
}> {
  override get message() {
    return `The devbox ${this.devbox} names a blueprint whose id is not known yet.`;
  }
}

/** A user label uses the key namespace of Alchemy's ownership labels. */
export class DevboxReservedLabel extends Data.TaggedError("NamespaceLabs.DevboxReservedLabel")<{
  readonly keys: ReadonlyArray<string>;
}> {
  override get message() {
    return `The devbox labels ${this.keys.join(", ")} use Alchemy's alchemy. prefix; rename them.`;
  }
}

/** Namespace answered a devbox create or update without the devbox. */
export class DevboxNotReturned extends Data.TaggedError("NamespaceLabs.DevboxNotReturned")<{
  readonly devbox: string;
}> {
  override get message() {
    return `Namespace returned no devbox for ${this.devbox}`;
  }
}

const SERVICES_LABEL = `${ALCHEMY_LABEL_PREFIX}services`;

const servicesLabel = (services: readonly ServiceSpec[]) =>
  sha256Object(services).pipe(Effect.map((value): Label => ({ name: SERVICES_LABEL, value })));

const toAttributes = (
  devbox: DevBox,
  services: ServiceSpec[] | undefined,
  instanceId: string | undefined,
): DevboxAttributes => ({
  id: devbox.id,
  name: devbox.name,
  createdAt: devbox.createdAt,
  site: devbox.site,
  imageRef: devbox.imageRef,
  shape: devbox.instanceShape,
  volumeName: devbox.volumeName,
  volumeSizeGb: Number(devbox.volumeSizeGb),
  cacheVolumeSizeGb: Number(devbox.cacheVolumeSizeGb),
  workspaceDir: devbox.workspaceDir,
  mainUser: devbox.mainUser,
  accessMode: devbox.accessMode,
  httpAccessMode: devbox.httpAccessMode,
  busyEnsureMinimumDuration: devbox.busyEnsureMinimumDuration,
  integrations: devbox.integrations,
  networkPolicy: devbox.networkPolicy,
  versionControl: devbox.versionControl,
  purpose: devbox.documentedPurpose,
  ephemeral: devbox.ephemeral,
  labels: userLabels(devbox.labels),
  instanceId,
  services,
  workloadToken:
    accessLevelOf(devbox.workloadToken) === undefined ? undefined : devbox.workloadToken,
});

const active = (devbox: DevBox | undefined) =>
  devbox === undefined || devbox.destroyedAt !== undefined ? undefined : devbox;

const byId = (id: string) =>
  fetch({ id }).pipe(
    Effect.map((response) => active(response.devbox)),
    Effect.catchTag("DevboxNotFound", () => Effect.undefined),
  );

const byName = (name: string) =>
  fetch({ name }).pipe(
    Effect.map((response) => active(response.devbox)),
    Effect.catchTag("DevboxNotFound", () => Effect.undefined),
  );

const returned = (name: string) => (response: { devbox?: DevBox }) =>
  response.devbox === undefined
    ? Effect.fail(new DevboxNotReturned({ devbox: name }))
    : Effect.succeed(response.devbox);

const devboxName = Effect.fn(function* (id: string, ...candidates: (string | undefined)[]) {
  return (
    candidates.find((candidate) => candidate !== undefined) ??
    (yield* createPhysicalName({ id, maxLength: 63, lowercase: true }))
  );
});

const UPDATE_IN_PLACE = [
  "shape",
  "busyEnsureMinimumDuration",
  "integrations",
  "volumeSizeGb",
  "privileged",
  "networkPolicy",
  "httpAccessMode",
] as const satisfies ReadonlyArray<keyof DevboxProps>;

const BLUEPRINT_PROPS = [
  "name",
  "blueprint",
  "site",
  "accessMode",
  "purpose",
  "labels",
  "activate",
] as const satisfies ReadonlyArray<keyof DevboxProps>;

const IN_PLACE = new Set<string>([...UPDATE_IN_PLACE, "activate"]);

const FROM_BLUEPRINT = new Set<string>(BLUEPRINT_PROPS);

const blueprintIdOf = (blueprint: DevboxBlueprint | string | undefined) => {
  if (blueprint === undefined || typeof blueprint === "string") return blueprint;
  const id: unknown = blueprint.id;
  return typeof id === "string" ? id : undefined;
};

const replacingKeys = (news: DevboxProps, olds: DevboxProps) => {
  const newIds = { ...news, blueprint: blueprintIdOf(news.blueprint) };
  const oldIds = { ...olds, blueprint: blueprintIdOf(olds.blueprint) };
  return Object.keys({ ...newIds, ...oldIds }).filter(
    (key) => !IN_PLACE.has(key) && !deepEqual(Reflect.get(newIds, key), Reflect.get(oldIds, key)),
  );
};

const shrinks = (news: DevboxProps, olds: DevboxProps) =>
  news.volumeSizeGb !== undefined &&
  olds.volumeSizeGb !== undefined &&
  news.volumeSizeGb < olds.volumeSizeGb;

const observedDiffers = (news: DevboxProps, output: DevboxAttributes) =>
  (news.site !== undefined && news.site !== output.site) ||
  (news.accessMode !== undefined && news.accessMode !== output.accessMode) ||
  (news.purpose !== undefined && news.purpose !== output.purpose) ||
  !deepEqual(news.labels ?? {}, output.labels) ||
  (accessLevelOf(news.workloadToken) !== undefined &&
    accessLevelOf(news.workloadToken) !== accessLevelOf(output.workloadToken));

const blueprintConflicts = (props: DevboxProps) =>
  props.blueprint === undefined
    ? []
    : Object.entries(props).flatMap(([key, value]) =>
        value === undefined || FROM_BLUEPRINT.has(key) ? [] : [key],
      );

const validate = Effect.fn(function* (props: DevboxProps) {
  const reserved = reservedLabelKeys(props.labels);
  if (reserved.length > 0) return yield* new DevboxReservedLabel({ keys: reserved });
  const keys = blueprintConflicts(props);
  if (keys.length > 0) {
    return yield* new DevboxBlueprintConflict({
      keys,
      message: `A Devbox created from a blueprint takes only ${BLUEPRINT_PROPS.join(", ")}; remove ${keys.join(", ")} or drop \`blueprint\`.`,
    });
  }
});

const updateFields = (news: DevboxProps, live: DevBox): Omit<UpdateRequest, "name"> => {
  const fields: Omit<UpdateRequest, "name"> = {};
  if (news.shape !== undefined && !deepEqual(news.shape, live.instanceShape)) {
    fields.instanceShape = news.shape;
  }
  if (
    news.busyEnsureMinimumDuration !== undefined &&
    news.busyEnsureMinimumDuration !== live.busyEnsureMinimumDuration
  ) {
    fields.busyEnsureMinimumDuration = news.busyEnsureMinimumDuration;
  }
  if (news.integrations !== undefined && !deepEqual(news.integrations, live.integrations)) {
    fields.integrations = news.integrations;
  }
  if (news.volumeSizeGb !== undefined && news.volumeSizeGb > Number(live.volumeSizeGb)) {
    fields.volumeSizeGb = String(news.volumeSizeGb);
  }
  if (news.privileged !== undefined && news.privileged !== live.spec?.privileged) {
    fields.privileged = news.privileged;
  }
  if (news.networkPolicy !== undefined && !deepEqual(news.networkPolicy, live.networkPolicy)) {
    fields.networkPolicy = news.networkPolicy;
  }
  if (news.httpAccessMode !== undefined && !deepEqual(news.httpAccessMode, live.httpAccessMode)) {
    fields.httpAccessMode = news.httpAccessMode;
  }
  return fields;
};

const blueprintSpec = (blueprintId: string) =>
  listBlueprints.items({}).pipe(
    Stream.filter((blueprint) => blueprint.id === blueprintId),
    Stream.runHead,
    Effect.map((found) => Option.getOrUndefined(found)?.spec),
  );

const recoveredServices = Effect.fn(function* (
  devbox: DevBox,
  candidate: ServiceSpec[] | undefined,
) {
  const stamped = fromLabels(devbox.labels)[`alchemy::services`];
  if (stamped === undefined || candidate === undefined) return undefined;
  const { value } = yield* servicesLabel(candidate);
  return value === stamped ? candidate : undefined;
});

const shortfall = (
  wanted: { bindingServices: ServiceSpec[]; workloadToken: WorkloadTokenSpec | undefined },
  services: ServiceSpec[] | undefined,
  workloadToken: WorkloadTokenSpec | undefined,
) => {
  const missing = wanted.bindingServices.filter(
    (service) => services === undefined || !services.some((existing) => covers(service, existing)),
  );
  const level = accessLevelOf(wanted.workloadToken);
  const held = accessLevelOf(workloadToken);
  return [
    ...(missing.length === 0
      ? []
      : [
          `${services === undefined ? "cannot be confirmed to run" : "does not run"} the service${missing.length === 1 ? "" : "s"} ${missing.map((service) => service.name).join(", ")}`,
        ]),
    ...(level === undefined || level === held
      ? []
      : [`holds the workload token ${held ?? "default"}, not ${level}`]),
  ];
};

export const DevboxProvider = () =>
  Provider.succeed(Devbox, {
    stables: ["id", "name", "volumeName"],

    list: () =>
      list.items({}).pipe(
        Stream.filter(
          (devbox) => isAlchemyLabelled(devbox.labels) && devbox.destroyedAt === undefined,
        ),
        Stream.map((devbox) => toAttributes(devbox, undefined, undefined)),
        Stream.runCollect,
      ),

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return;
      yield* validate(news);
      if (
        replacingKeys(news, olds).length > 0 ||
        shrinks(news, olds) ||
        (output !== undefined && observedDiffers(news, output))
      ) {
        return news.name !== undefined && news.name === olds.name
          ? ({ action: "replace", deleteFirst: true } as const)
          : ({ action: "replace" } as const);
      }
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const live =
        (output === undefined ? undefined : yield* byId(output.id)) ??
        (yield* byName(yield* devboxName(id, output?.name, olds.name)));
      if (live === undefined) return undefined;
      const attributes = toAttributes(live, output?.services, output?.instanceId);
      return (yield* hasAlchemyLabels(id, live.labels))
        ? attributes
        : unownedUnlessPrevious(attributes, previous, "id");
    }),

    reconcile: Effect.fn(function* ({ id, news, output, bindings }) {
      yield* validate(news);
      const name = yield* devboxName(id, news.name, output?.name);
      const desired = yield* resolveDevboxBindings(news, bindings);
      const blueprintId = blueprintIdOf(news.blueprint);
      if (news.blueprint !== undefined && blueprintId === undefined) {
        return yield* new DevboxBlueprintUnresolved({ devbox: name });
      }
      const blueprint = blueprintId === undefined ? undefined : yield* blueprintSpec(blueprintId);
      const createsWith =
        blueprintId === undefined
          ? { services: desired.services, workloadToken: desired.workloadToken }
          : { services: blueprint?.services ?? [], workloadToken: blueprint?.workloadToken };

      const claim = Effect.fn(function* () {
        const live = yield* byName(name);
        if (live !== undefined && (yield* hasAlchemyLabels(id, live.labels))) {
          return { devbox: live, instanceId: undefined, services: undefined };
        }
        return yield* new OwnedBySomeoneElse({
          message: `The devbox ${name} already exists and does not carry this resource's ownership labels.`,
          resourceType: Devbox.Type,
          logicalId: id,
          physicalName: name,
        });
      });

      const create_ = Effect.fn(function* () {
        if (blueprintId !== undefined) {
          const reasons = shortfall(desired, createsWith.services, createsWith.workloadToken);
          if (reasons.length > 0) {
            return yield* new DevboxBlueprintMissingBinding({
              devbox: name,
              blueprint: blueprintId,
              reason: reasons.join(" and "),
            });
          }
        }
        const labels = [
          ...toLabels(news.labels),
          ...(yield* createInternalLabels(id)),
          yield* servicesLabel(createsWith.services),
        ];
        const created =
          blueprintId !== undefined
            ? yield* createFromBlueprint({
                name,
                blueprintId,
                activate: news.activate,
                documentedPurpose: news.purpose,
                overrides: { site: news.site, accessMode: news.accessMode },
                labels,
              })
            : yield* create({
                name,
                imageRef: news.image,
                imageName: news.imageName,
                instanceShape: news.shape,
                site: news.site,
                volumeSizeGb:
                  news.volumeSizeGb === undefined ? undefined : String(news.volumeSizeGb),
                cacheVolumeSizeGb:
                  news.cacheVolumeSizeGb === undefined ? undefined : String(news.cacheVolumeSizeGb),
                versionControl: news.versionControl,
                busyEnsureMinimumDuration: news.busyEnsureMinimumDuration,
                accessMode: news.accessMode,
                sessions: news.sessions,
                integrations: news.integrations,
                documentedPurpose: news.purpose,
                ephemeral: news.ephemeral,
                privileged: news.privileged,
                environment: news.environment,
                networkPolicy: news.networkPolicy,
                ports: news.ports,
                labels,
                initScript: news.initScript,
                persistenceMode: news.persistenceMode,
                services: desired.services,
                workloadToken: desired.workloadToken,
                features: news.features,
                activate: news.activate,
              });
        return {
          devbox: yield* returned(name)(created),
          instanceId: created.instanceId === "" ? undefined : created.instanceId,
          services: createsWith.services,
        };
      });

      const observed = output === undefined ? yield* byName(name) : yield* byId(output.id);
      const ensured =
        observed !== undefined
          ? {
              devbox: observed,
              instanceId: output?.instanceId,
              services: observed.id === output?.id ? output.services : undefined,
            }
          : yield* create_().pipe(Effect.catchTag("DevboxAlreadyExists", () => claim()));
      const services =
        ensured.services ?? (yield* recoveredServices(ensured.devbox, createsWith.services));

      const reasons = shortfall(desired, services, ensured.devbox.workloadToken);
      if (reasons.length > 0) {
        return yield* new DevboxReplaceRequired({
          devbox: name,
          reason: `it ${reasons.join(" and ")}`,
        });
      }

      const fields = updateFields(news, ensured.devbox);
      const devbox =
        Object.keys(fields).length === 0
          ? ensured.devbox
          : yield* update({ name: ensured.devbox.name, ...fields }).pipe(
              Effect.flatMap(returned(name)),
            );
      return toAttributes(devbox, services, ensured.instanceId);
    }),

    delete: Effect.fn(function* ({ output }) {
      const live = yield* byName(output.name);
      if (live?.id === output.id) yield* expire({ name: output.name });
    }),
  });
