import * as Limrun from "@distilled.cloud/limrun";
import * as limrun from "@distilled.cloud/limrun/limrun";
import * as LimrunRetry from "@distilled.cloud/limrun/Retry";
import { Unowned } from "alchemy/AdoptPolicy";
import type * as Bundle from "alchemy/Bundle/Bundle";
import { isResolved } from "alchemy/Diff";
import { isOutput } from "alchemy/Output";
import { Platform, type Main, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import type { LookupMethod, Resource, ResourceBinding } from "alchemy/Resource";
import { createHostRuntimeContext, type HostRuntimeContext } from "alchemy/Runtime/Process";
import { type ServerHost } from "alchemy/Runtime/ServerHost";
import { Stack } from "alchemy/Stack";
import { diffTags } from "alchemy/Tags";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { LimrunUnexpectedResponse, SandboxTerminated, SandboxWaitTimedOut } from "./Errors.ts";
import { isGone, toGoDuration } from "./internal/Instance.ts";
import {
  definedLabels,
  generationLabels,
  hasAnyAlchemyLabel,
  hasOwnershipLabels,
  labelSelector,
  userLabels,
} from "./internal/Ownership.ts";
import {
  bundleProgram,
  DEFAULT_PORT,
  deployProgram,
  isProgramRunning,
  type ProgramSource,
  type ProgramState,
} from "./internal/Program.ts";
import type { Providers } from "./Providers.ts";

/** The kind of Limrun instance: `macos` is a full macOS virtual machine. */
export type SandboxKind = "macos";

/** The virtual machine's size, named for its vCPUs and GiB of memory. */
export type SandboxSize = limrun.MacOSInstanceSize;

/** Where Limrun may place the sandbox. */
export type SandboxJurisdiction = "us" | "eu" | "as";

/** Where a sandbox is in its life. `terminating` and `terminated` are gone for good. */
export type SandboxState = limrun.MacOSInstanceState;

/** The asset permissions the sandbox's own token carries. */
export interface SandboxRole {
  /** Asset permissions, e.g. `asset:*:read`. An empty list grants nothing. */
  permissions: string[];
}

/** What bindings attach to a sandbox that runs a program: its process's environment. */
export interface SandboxBinding {
  /** Environment variables a binding adds to the program's process. */
  env?: Record<string, string | Redacted.Redacted<string>>;
}

export interface SandboxProps extends PlatformProps {
  /**
   * The kind of Limrun instance; `macos` is a full macOS virtual machine.
   * Changing it replaces the sandbox.
   * @default "macos"
   */
  kind?: SandboxKind;
  /**
   * Your own labels. Updated in place. Keys hold letters, digits, `-`, `_`
   * and `.`, and start and end with a letter or digit.
   */
  labels?: Record<string, string>;
  /**
   * The asset permissions the sandbox's token carries. Updated in place.
   * Omitted, Limrun applies the organization's default at create, and a later
   * removal leaves the current role in place.
   */
  role?: SandboxRole;
  /**
   * The virtual machine's size, named for its vCPUs and GiB of memory.
   * Changing it replaces the sandbox.
   * @default "4c15g"
   */
  size?: SandboxSize;
  /** A human-readable name shown in the Limrun console. Changing it replaces the sandbox. */
  displayName?: string;
  /**
   * The folder-style name Limrun files the sandbox under. Omitted, Limrun
   * uses `users/<user>/<id>`. Changing it replaces the sandbox.
   */
  name?: string;
  /**
   * The jurisdiction Limrun places the sandbox in. Omitted, Limrun picks
   * one. Changing it replaces the sandbox.
   */
  jurisdiction?: SandboxJurisdiction;
  /**
   * How long the sandbox may go without input or API calls before Limrun
   * ends it, at most 24 hours. Changing it replaces the sandbox.
   * @default the organization's default (3 minutes for a new organization)
   */
  inactivityTimeout?: Duration.Input;
  /**
   * How long the sandbox may run in total before Limrun ends it. Zero means
   * no limit. Changing it replaces the sandbox.
   * @default the organization's default
   */
  hardTimeout?: Duration.Input;
  /**
   * Environment variables of the program started from `main`. Changing them
   * restarts the program.
   */
  env?: Record<string, string | Redacted.Redacted<string>>;
  /**
   * Module entrypoint of a program to run in the sandbox, typically
   * `import.meta.url` in the class form. Alchemy bundles it for Node.
   */
  main?: string;
  /**
   * Port the program listens on inside the sandbox. Written to `PORT`.
   * @default 3000
   */
  port?: number;
  /**
   * Named export to load from `main`.
   * @default "default"
   */
  handler?: string;
  /** Bundler configuration for `main`. */
  build?: Bundle.BundleConfig;
}

export interface SandboxAttributes {
  /** Limrun's instance id (`macos_<region>_<id>`). */
  sandboxId: string;
  /** The kind of Limrun instance. */
  kind: SandboxKind;
  /** The size requested at create, or `undefined` for Limrun's default. Limrun doesn't report it back. */
  size: SandboxSize | undefined;
  /** The folder-style name Limrun files the sandbox under. */
  name: string | undefined;
  /** The human-readable name shown in the Limrun console. */
  displayName: string | undefined;
  /** The organization the sandbox belongs to. */
  organizationId: string;
  /** The region Limrun placed the sandbox in, e.g. `us-east2`. */
  region: string;
  /** When the sandbox was created, as an RFC 3339 timestamp. */
  createdAt: string;
  /** Your labels, without Alchemy's. */
  labels: Record<string, string>;
  /** The inactivity timeout as Limrun reports it, a Go duration such as `3m0s`. */
  inactivityTimeout: string;
  /** The hard timeout as Limrun reports it, a Go duration such as `15m0s`. */
  hardTimeout: string | undefined;
  /** The sandbox's API endpoint. Calls need a token Limrun issues per request. */
  apiUrl: string | undefined;
  /** The sandbox's WebSocket endpoint. */
  endpointWebSocketUrl: string | undefined;
  /** The sandbox's MCP endpoint. */
  mcpUrl: string | undefined;
  /** The program the sandbox runs, for a sandbox with `main`. */
  program: ProgramState | undefined;
}

/** Find a sandbox the stack doesn't manage. */
export interface SandboxLookup {
  /** Limrun's instance id. */
  sandboxId: string;
  /**
   * The kind of Limrun instance.
   * @default "macos"
   */
  kind?: SandboxKind;
}

export type Sandbox = Resource<
  "Limrun.Sandbox",
  SandboxProps,
  SandboxAttributes,
  SandboxBinding,
  Providers,
  SandboxLookup
>;

export type SandboxServices = ServerHost;

/** A program's shape: a long-running server returning `{ fetch }`, or `host.run` loops. */
export type SandboxShape = Main<SandboxServices>;

export type SandboxRuntimeContext = HostRuntimeContext;

/**
 * A Limrun sandbox the stack owns: a macOS virtual machine (`kind: "macos"`)
 * that Limrun runs until it goes idle.
 *
 * Limrun ends the sandbox after `inactivityTimeout` without input or API
 * calls, or at `hardTimeout`, and it can't be stopped and started again.
 * Once it has ended, the next deploy that touches it creates a new one with
 * a new `sandboxId`.
 *
 * Alchemy labels the sandbox with its stack, stage and logical ID
 * (`alchemy.stack`, `alchemy.stage`, `alchemy.id`) and its generation
 * (`alchemy.instance`) to recognise the sandboxes it owns.
 *
 * :::caution
 * Changing `kind`, `size`, `displayName`, `name`, `jurisdiction`,
 * `inactivityTimeout` or `hardTimeout`, or adding or removing `main`,
 * creates a fresh sandbox and ends the old one.
 * :::
 *
 * ### Creating a Sandbox
 * **Example:** A macOS sandbox
 * ```typescript
 * import * as Limrun from "@alchemy.run/limrun";
 *
 * export const DevBox = Limrun.Sandbox("DevBox", {});
 * ```
 *
 * ### Labels
 * **Example:** Label a sandbox
 * ```typescript
 * export const DevBox = Limrun.Sandbox("DevBox", {
 *   labels: { team: "mobile", purpose: "ci" },
 * });
 * ```
 *
 * ### Timeouts and jurisdiction
 * **Example:** Keep a sandbox in the EU for up to an idle hour
 * ```typescript
 * export const DevBox = Limrun.Sandbox("DevBox", {
 *   jurisdiction: "eu",
 *   inactivityTimeout: "1 hour",
 *   hardTimeout: "8 hours",
 * });
 * ```
 *
 * ### Running a Program
 * The class form runs an Effect program in the sandbox: give it `main` and
 * an implementation, and Alchemy bundles the program for Node, uploads it
 * and starts it in the background. A code or `env` change uploads the new
 * bundle and restarts the process in the same sandbox. The program listens
 * on `port` inside the sandbox only; Limrun gives it no public URL.
 *
 * **Example:** An HTTP server
 * ```typescript
 * export default class Agent extends Limrun.Sandbox<Agent>()(
 *   "Agent",
 *   { main: import.meta.url, inactivityTimeout: "1 hour" },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.gen(function* () {
 *         return yield* HttpServerResponse.json({ ok: true });
 *       }),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ### Referencing a sandbox the stack doesn't manage
 * **Example:** Look one up by id
 * ```typescript
 * const shared = Limrun.Sandbox.lookup({
 *   sandboxId: "macos_useb_01m908hmr9eny884ctrdaymg3w",
 * });
 * ```
 *
 * @resource
 * @product Sandbox
 */
export const Sandbox: Platform<Sandbox, SandboxServices, SandboxShape, SandboxRuntimeContext> &
  LookupMethod<Sandbox> = Platform("Limrun.Sandbox", {
  createRuntimeContext: createHostRuntimeContext("Limrun.Sandbox"),
  sandbox: {},
});

const SANDBOX_KINDS: ReadonlyArray<SandboxKind> = ["macos"];

const instanceApi = (kind: SandboxKind) => {
  switch (kind) {
    case "macos":
      return {
        create: limrun.createMacosInstance,
        get: limrun.getMacosInstance,
        list: limrun.listMacosInstances,
        update: limrun.updateMacosInstance,
        delete: limrun.deleteMacosInstance,
      };
    default: {
      const unknownKind: never = kind;
      return unknownKind;
    }
  }
};

type Instance = limrun.MacOSInstance;

const LIVE_STATES: ReadonlyArray<SandboxState> = ["creating", "assigned", "ready"];

const toAttributes = (
  kind: SandboxKind,
  instance: Instance,
  size: SandboxSize | undefined,
): SandboxAttributes => ({
  sandboxId: instance.metadata.id,
  kind,
  size,
  name: instance.metadata.name,
  displayName: instance.metadata.displayName,
  organizationId: instance.metadata.organizationId,
  region: instance.spec.region,
  createdAt: instance.metadata.createdAt,
  labels: userLabels(instance.metadata.labels),
  inactivityTimeout: instance.spec.inactivityTimeout,
  hardTimeout: instance.spec.hardTimeout,
  apiUrl: instance.status.apiUrl,
  endpointWebSocketUrl: instance.status.endpointWebSocketUrl,
  mcpUrl: instance.status.mcpUrl,
  program: undefined,
});

const observeSandbox = (kind: SandboxKind, sandboxId: string) =>
  instanceApi(kind)
    .get({ id: sandboxId })
    .pipe(
      Effect.map((instance) => (isGone(instance.status.state) ? undefined : instance)),
      Effect.catchTag("InstanceNotFound", () => Effect.undefined),
    );

const programRunning = (kind: SandboxKind, sandboxId: string, state: ProgramState) =>
  instanceApi(kind)
    .get({ id: sandboxId })
    .pipe(
      Effect.flatMap((instance) =>
        isProgramRunning(state).pipe(Effect.provide(Limrun.instanceConnectionFor(instance))),
      ),
      Effect.catchTag(["InstanceNotFound", "InstanceNotRunning", "ConfigError"], () =>
        Effect.succeed(false),
      ),
    );

const findGeneration = Effect.fn(function* (kind: SandboxKind, id: string, instanceId: string) {
  const labels = yield* generationLabels(id, instanceId);
  const found = yield* Stream.runCollect(
    instanceApi(kind)
      .list.items({ labelSelector: labelSelector(labels) })
      .pipe(
        Stream.filter((instance) => !isGone(instance.status.state)),
        Stream.mapEffect((instance) => observeSandbox(kind, instance.metadata.id)),
        Stream.filter((instance) => instance !== undefined),
      ),
  );
  return Array.from(found)[0];
});

const waitUntilReady = Effect.fn(function* (kind: SandboxKind, instance: Instance) {
  const current =
    instance.status.state === "ready"
      ? instance
      : yield* instanceApi(kind)
          .get({ id: instance.metadata.id })
          .pipe(
            Effect.repeat({
              schedule: Schedule.spaced("2 seconds"),
              until: (got) => got.status.state === "ready" || isGone(got.status.state),
              times: 30,
            }),
          );
  if (isGone(current.status.state)) {
    return yield* new SandboxTerminated({
      message: `Limrun ended sandbox ${current.metadata.id} before it was ready: ${
        current.status.errorMessage ?? current.status.terminationReason ?? "no reason given"
      }`,
      sandboxId: current.metadata.id,
      reason: current.status.errorMessage ?? current.status.terminationReason,
    });
  }
  if (current.status.state !== "ready") {
    return yield* new SandboxWaitTimedOut({
      message: `Sandbox ${current.metadata.id} was not ready within 60 seconds`,
      sandboxId: current.metadata.id,
      state: current.status.state,
    });
  }
  return current;
});

const observeEnsured = (kind: SandboxKind, sandboxId: string) =>
  instanceApi(kind)
    .get({ id: sandboxId })
    .pipe(
      Effect.retry({
        while: (error) => error._tag === "InstanceNotFound",
        schedule: Schedule.spaced("1 second"),
        times: 5,
      }),
    );

const samePermissions = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && [...a].sort().every((value, i) => value === [...b].sort()[i]);

const ensureSandbox = Effect.fn(function* (
  kind: SandboxKind,
  id: string,
  instanceId: string,
  request: limrun.CreateMacosInstanceRequest,
  note: (message: string) => Effect.Effect<void>,
) {
  return yield* Effect.gen(function* () {
    const found = yield* findGeneration(kind, id, instanceId);
    if (found !== undefined) return found;
    yield* note(`Creating ${kind} sandbox...`);
    return yield* instanceApi(kind).create(request).pipe(LimrunRetry.none);
  }).pipe(
    Effect.retry({
      while: (error) => error._tag === "GatewayTimeout" || error._tag === "BadGateway",
      schedule: Schedule.spaced("3 seconds"),
      times: 5,
    }),
  );
});

const syncSandbox = Effect.fn(function* (
  kind: SandboxKind,
  sandboxId: string,
  labels: Record<string, string>,
  role: SandboxRole | undefined,
) {
  const api = instanceApi(kind);
  yield* Effect.gen(function* () {
    const got = yield* api.get({ id: sandboxId });
    const { removed, upsert } = diffTags(definedLabels(got.metadata.labels), labels);
    const labelsChanged = removed.length > 0 || upsert.length > 0;
    const roleChanged =
      role !== undefined && !samePermissions(got.spec.role?.permissions ?? [], role.permissions);
    if (!labelsChanged && !roleChanged) return;
    if (got.eTag === undefined) {
      return yield* new LimrunUnexpectedResponse({
        message: `Limrun returned sandbox ${sandboxId} without an ETag`,
      });
    }
    yield* api.update({
      id: sandboxId,
      ifMatch: got.eTag,
      ...(labelsChanged ? { metadata: { labels } } : {}),
      ...(roleChanged ? { spec: { role: { permissions: role.permissions } } } : {}),
    });
  }).pipe(
    Effect.retry({
      while: (error) => error._tag === "InstanceChanged",
      schedule: Schedule.spaced("500 millis"),
      times: 3,
    }),
  );
});

const waitUntilGone = Effect.fn(function* (kind: SandboxKind, sandboxId: string) {
  const remaining = yield* observeSandbox(kind, sandboxId).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (instance) => instance === undefined,
      times: 20,
    }),
  );
  if (remaining !== undefined) {
    return yield* new SandboxWaitTimedOut({
      message: `Sandbox ${sandboxId} was still ${remaining.status.state} 20 seconds after delete`,
      sandboxId,
      state: remaining.status.state,
    });
  }
});

const durationMillis = (input: Duration.Input | undefined) =>
  input === undefined ? undefined : Duration.toMillis(Duration.fromInputUnsafe(input));

const replacingProps = (props: SandboxProps) =>
  JSON.stringify({
    kind: props.kind ?? "macos",
    program: props.main !== undefined,
    displayName: props.displayName,
    name: props.name,
    size: props.size,
    jurisdiction: props.jurisdiction,
    inactivityTimeout: durationMillis(props.inactivityTimeout),
    hardTimeout: durationMillis(props.hardTimeout),
  });

const activeBindings = (bindings: ReadonlyArray<ResourceBinding<SandboxBinding>>) =>
  bindings.filter(
    (binding: ResourceBinding<SandboxBinding> & { action?: string }) => binding.action !== "delete",
  );

const bindingEnv = (bindings: ReadonlyArray<ResourceBinding<SandboxBinding>>) =>
  activeBindings(bindings).reduce<Record<string, string | Redacted.Redacted<string>>>(
    (acc, binding) => ({ ...acc, ...binding.data?.env }),
    {},
  );

export const SandboxProvider = () =>
  Provider.effect(
    Sandbox,
    Effect.gen(function* () {
      const stack = yield* Stack;
      const alchemyEnv = {
        ALCHEMY_STACK_NAME: stack.name,
        ALCHEMY_STAGE: stack.stage,
        ALCHEMY_PHASE: "runtime",
        HOST: "0.0.0.0",
      };
      return {
        stables: [
          "sandboxId",
          "kind",
          "name",
          "displayName",
          "organizationId",
          "region",
          "createdAt",
          "inactivityTimeout",
          "hardTimeout",
        ],
        diff: Effect.fn(function* ({ news, olds, output }) {
          if (olds === undefined) return undefined;
          if (
            output !== undefined &&
            (yield* observeSandbox(output.kind, output.sandboxId)) === undefined
          ) {
            return { action: "replace" } as const;
          }
          if (isOutput(news) || Effect.isEffect(news) || Config.isConfig(news)) return undefined;
          const replacing = {
            kind: news.kind,
            main: news.main,
            size: news.size,
            displayName: news.displayName,
            name: news.name,
            jurisdiction: news.jurisdiction,
            inactivityTimeout: news.inactivityTimeout,
            hardTimeout: news.hardTimeout,
          };
          if (
            isResolved<SandboxProps>(replacing) &&
            replacingProps(olds) !== replacingProps(replacing)
          ) {
            return { action: "replace" } as const;
          }
          const main = news.main;
          if (output === undefined || typeof main !== "string") return undefined;
          const source = {
            main,
            handler: news.handler,
            isExternal: news.isExternal,
            build: news.build,
          };
          if (!isResolved<ProgramSource>(source)) return undefined;
          const { hash } = yield* bundleProgram(source);
          if (output.program === undefined || hash !== output.program.codeHash) {
            return { action: "update" } as const;
          }
          if (!(yield* programRunning(output.kind, output.sandboxId, output.program))) {
            return { action: "update" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output }) {
          const kind = output?.kind ?? olds?.kind ?? "macos";
          const instance =
            output === undefined
              ? yield* findGeneration(kind, id, instanceId)
              : yield* observeSandbox(kind, output.sandboxId);
          if (instance === undefined) return undefined;
          const attrs = {
            ...toAttributes(kind, instance, output?.size ?? olds?.size),
            program: output?.program,
          };
          return (yield* hasOwnershipLabels(id, instance.metadata.labels)) ? attrs : Unowned(attrs);
        }),
        lookup: Effect.fn(function* ({ sandboxId, kind }) {
          const resolvedKind = kind ?? "macos";
          const instance = yield* observeSandbox(resolvedKind, sandboxId);
          return instance === undefined
            ? undefined
            : toAttributes(resolvedKind, instance, undefined);
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output, bindings, session }) {
          const kind = news.kind ?? "macos";
          const owner = yield* generationLabels(id, instanceId);
          const labels = { ...news.labels, ...owner };

          const request: limrun.CreateMacosInstanceRequest = {
            wait: true,
            metadata: {
              labels,
              ...(news.displayName === undefined ? {} : { displayName: news.displayName }),
              ...(news.name === undefined ? {} : { name: news.name }),
            },
            spec: {
              ...(news.size === undefined ? {} : { size: news.size }),
              ...(news.jurisdiction === undefined ? {} : { jurisdiction: news.jurisdiction }),
              ...(news.inactivityTimeout === undefined
                ? {}
                : { inactivityTimeout: toGoDuration(news.inactivityTimeout) }),
              ...(news.hardTimeout === undefined
                ? {}
                : { hardTimeout: toGoDuration(news.hardTimeout) }),
              ...(news.role === undefined ? {} : { role: { permissions: news.role.permissions } }),
            },
          };

          let known = output?.kind === kind ? output.sandboxId : undefined;
          let ensured = false;
          const final = yield* Effect.gen(function* () {
            const current =
              known === undefined
                ? undefined
                : ensured
                  ? yield* observeEnsured(kind, known)
                  : yield* observeSandbox(kind, known);
            const instance =
              current ?? (yield* ensureSandbox(kind, id, instanceId, request, session.note));
            known = instance.metadata.id;
            if (current === undefined) ensured = true;
            const ready = yield* waitUntilReady(kind, instance);
            yield* syncSandbox(kind, ready.metadata.id, labels, news.role);
            return yield* instanceApi(kind).get({ id: ready.metadata.id });
          }).pipe(
            Effect.retry({
              while: (error) =>
                error._tag === "InstanceNotFound" || error._tag === "InstanceTerminating",
              times: 2,
            }),
          );
          const attrs = toAttributes(kind, final, news.size);
          if (news.main === undefined) return attrs;

          const port = news.port ?? DEFAULT_PORT;
          const program = yield* deployProgram({
            id,
            source: { ...news, main: news.main },
            port,
            env: { ...bindingEnv(bindings), ...alchemyEnv, PORT: String(port), ...news.env },
            previous: output?.sandboxId === final.metadata.id ? output.program : undefined,
            note: session.note,
          }).pipe(Effect.provide(Limrun.instanceConnectionFor(final)));
          return { ...attrs, program };
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* instanceApi(output.kind).delete({ id: output.sandboxId });
          yield* waitUntilGone(output.kind, output.sandboxId);
        }),
        list: Effect.fn(function* () {
          const found = yield* Effect.forEach(SANDBOX_KINDS, (kind) =>
            Stream.runCollect(
              Stream.mergeAll(
                LIVE_STATES.map((state) => instanceApi(kind).list.items({ state })),
                { concurrency: LIVE_STATES.length },
              ).pipe(
                Stream.filter((instance) => hasAnyAlchemyLabel(instance.metadata.labels)),
                Stream.map((instance) => toAttributes(kind, instance, undefined)),
              ),
            ),
          );
          return found.flatMap((chunk) => Array.from(chunk));
        }),
      };
    }),
  );
