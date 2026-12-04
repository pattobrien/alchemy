import * as BuildPlan from "@alchemy.run/docker/BuildPlan";
import type { ContainerRuntime } from "@alchemy.run/docker/ContainerRuntime";
import { Credentials } from "@distilled.cloud/agent37/Credentials";
import { none as withoutRetries } from "@distilled.cloud/agent37/Retry";
import * as Agent37 from "@distilled.cloud/agent37/sandbox";
import { Unowned } from "alchemy/AdoptPolicy";
import type * as Bundle from "alchemy/Bundle/Bundle";
import { deepEqual, isResolved } from "alchemy/Diff";
import type { InputProps } from "alchemy/Input";
import { createPhysicalName } from "alchemy/PhysicalName";
import { Platform, type Main, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import { Resource, type ResourceBinding } from "alchemy/Resource";
import { createHostRuntimeContext, type HostRuntimeContext } from "alchemy/Runtime/Process";
import type { ServerHost } from "alchemy/Runtime/ServerHost";
import { Stack } from "alchemy/Stack";
import { sha256Object } from "alchemy/Util/sha256";
import * as ByteSize from "effect/ByteSize";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import {
  ALCHEMY_METADATA_PREFIX,
  hasOwnershipMetadata,
  isAlchemyOwned,
  isGeneration,
  ownershipMetadata,
  reservedMetadataKeys,
  stringMetadata,
  userMetadata,
} from "./internal/Ownership.ts";
import { waitUntilSettled } from "./internal/Settle.ts";
import {
  generatedTemplateName,
  packPlanContext,
  publishedTemplate,
  runTemplateBuild,
} from "./internal/TemplateContext.ts";
import type { Providers } from "./Providers.ts";

/**
 * `default` is a gVisor sandbox. `vm` is a whole virtual machine with its own
 * kernel at 2.5x the default compute rate. `performance` is a VM with
 * dedicated cores at 4x.
 */
export type SandboxType = "default" | "vm" | "performance";

/** Where a sandbox runs. `eu` and `ap-south` run only `vm` and `performance` sandboxes. */
export type SandboxRegion = "us" | "eu" | "ap-south";

/** Where a sandbox is in its life. */
export type SandboxState = Agent37.InstanceStatus;

/**
 * Where a sandbox can connect: the public internet, nothing (DNS included),
 * or an allow list of domains (`github.com`, `*.github.com`) and IPv4
 * addresses and ranges, up to 100 entries.
 */
export type SandboxNetwork = "allow-all" | "deny-all" | { allow: string[] };

/** What bindings attach to a sandbox: environment variables. */
export interface SandboxBinding {
  env?: Record<string, any>;
}

/** The values a sandbox's `env` takes. */
export type SandboxEnv = Record<string, string | Redacted.Redacted<string>>;

export interface SandboxProps<Env extends SandboxEnv = SandboxEnv> extends PlatformProps {
  /**
   * A label for the sandbox, up to 60 characters. Not unique. Renamed in
   * place. When it is set and exactly one sandbox Alchemy doesn't own has
   * it, a deploy refuses that sandbox unless it adopts it.
   * @default a name generated from the stack, stage and logical ID
   */
  name?: string;
  /**
   * The template the sandbox runs: a system template (`agent37-base`,
   * `agent37-hermes`, `agent37-claude-code`, ...), a workspace template, or
   * another workspace's public template as `{workspaceId}/{name}`, with an
   * optional `@<version>` pin. Changing it updates the sandbox in place: its
   * id, URL and the data under `mountPath` stay, everything else is rebuilt
   * from the new image. Not allowed with `main`, which builds the sandbox's
   * own template.
   * @default "agent37-base"
   */
  template?: string;
  /**
   * `default`, `vm` or `performance`. `vm` and `performance` need a funded
   * workspace. Changing it replaces the sandbox.
   * @default "default"
   */
  type?: SandboxType;
  /**
   * Where the sandbox runs. There is no fallback when the region is full.
   * Changing it replaces the sandbox.
   * @default "us"
   */
  region?: SandboxRegion;
  /**
   * The absolute folder the disk is mounted at, and the one folder a
   * template change keeps. Any absolute path except `/`. Setting it to a
   * different folder than the sandbox has replaces the sandbox. Removing it
   * also replaces the sandbox, since the default depends on the template.
   * @default the image user's home folder (`/home/node` on system templates)
   */
  mountPath?: string;
  /**
   * The sandbox's shape. Valid shapes are 2 vCPU / 4 GB, 4 / 8, 4 / 16,
   * 4 / 32, and on `vm` or `performance` also 8 / 64. `memory` and `disk`
   * take a `ByteSize.Input` that is a whole number of GB (`"8 GB"`; a bare
   * number is bytes). Only the dimensions you set are managed. A change
   * resizes the sandbox in place, restarting its container; a smaller
   * `disk` replaces it, since disks only grow.
   * @default 2 vCPU, 4 GB memory, and a disk sized by the shape
   */
  resources?: {
    cpu?: number;
    memory?: ByteSize.Input;
    disk?: ByteSize.Input;
  };
  /**
   * Environment variables for the container, on top of the bindings'.
   * Agent37 never returns them, so Alchemy records a hash of what it sent
   * and compares against that. A change restarts a running sandbox so it
   * takes effect; a stopped sandbox picks it up when it next starts.
   *
   * The environment is write-only: Alchemy can clear only the keys it set
   * itself. Keys an adopted sandbox had before Alchemy took it over stay
   * until you set them to a new value.
   */
  env?: Env;
  /**
   * Your own key/value pairs, stored beside Alchemy's `alchemy::` ownership
   * keys and never interpreted. Keys starting with `alchemy::` are
   * rejected. Updated in place.
   */
  metadata?: Record<string, string>;
  /**
   * Sleep the sandbox once no bytes have moved through its URLs for
   * `idleTimeout`. A sleeping sandbox bills its disk alone and wakes on the
   * next request. Updated in place.
   * @default false
   */
  autoSleep?: boolean;
  /**
   * How long the sandbox must be idle before it sleeps, between 5 minutes
   * and 24 hours. Only meaningful with `autoSleep`. Updated in place.
   * @default "15 minutes"
   */
  idleTimeout?: Duration.Input;
  /**
   * Delete the sandbox once it has stayed asleep or stopped this long,
   * between 1 hour and 365 days. Updated in place.
   * @default the sandbox is kept until it is deleted
   */
  autoDelete?: Duration.Input;
  /**
   * Where the sandbox can connect. Applies to the running sandbox within
   * seconds. Updated in place.
   * @default "allow-all"
   */
  network?: SandboxNetwork;
  /**
   * The monthly cap on the sandbox's managed usage (managed LLM, Brave
   * search, Composio, Perflo), in micro-USD (USD x 1,000,000). Spend still
   * draws the workspace wallet. Updated in place.
   * @default 0
   */
  monthlyBudget?: number;
  /**
   * Module entrypoint of a program the sandbox runs, typically
   * `import.meta.url` in the class form or a handler file in the async form.
   * Alchemy bundles it, has Agent37 build it into a template the sandbox
   * owns, and runs the sandbox on that template. A code change builds a new
   * revision of the same template and moves the sandbox onto it in place,
   * keeping its id, URLs and the data under `mountPath`.
   */
  main?: string;
  /**
   * Named export to load from `main`.
   * @default "default"
   */
  handler?: string;
  /**
   * Runtime the program runs on: `node` or `bun`, optionally with the
   * version the base image is tagged with (`"node24"`, `"bun1.3"`).
   * @default "node" (`node:26-slim`)
   */
  runtime?: ContainerRuntime;
  /**
   * Base image the program runs on. It needs the {@link runtime}'s
   * executable on the `PATH`.
   * @default the {@link runtime}'s base image
   */
  image?: string;
  /**
   * Port the program listens on. Written to `PORT` and to the template's
   * default port, and `url` routes to it. Changing it builds a new revision
   * and moves the sandbox onto it in place.
   * @default 3000
   */
  port?: number;
  /** Bundler options for `main`. */
  build?: Bundle.BundleConfig;
  /**
   * Open the program's port to anyone. Alchemy keeps one public port on
   * `port`, at `https://p{port}-{sandboxId}.agent37.app`, and `url` is that public
   * URL. Otherwise `url` is the port's own URL,
   * `https://{sandboxId}-{port}.agent37.app`, which needs the workspace key
   * as `X-Agent37-Key`. Updated in place.
   * @default false
   */
  public?: boolean;
}

/** The program a sandbox with `main` runs. */
export interface SandboxProgram {
  /** The template the sandbox owns, built from the program. */
  template: string;
  /** The template revision the program was published as. */
  templateRevision: number | undefined;
  /** Content hash of the bundle and the generated Dockerfile. */
  hash: string;
  /** The port the program listens on. */
  port: number;
  /** The command the template runs. */
  command: string[];
  /** Whether the program's port is public. */
  public: boolean;
}

/** A public port: a permanent, unauthenticated URL for one port of the sandbox. */
export interface SandboxPublicPort {
  /** The container port the URL routes to. */
  port: number;
  /** The public URL. Without a `prefix` its random hostname is the only credential. */
  url: Redacted.Redacted<string>;
  /** The prefix chosen at creation, or `undefined` for a random hostname. */
  prefix: string | undefined;
  /** The port's display name. */
  label: string | undefined;
}

/** Why the sandbox's most recent lifecycle operation failed. */
export interface SandboxStatusReason {
  /** The failure code, for example `provisioning_failed`. */
  code: string;
  /** The classified failure reason. */
  message: string;
  /** Raw failure output, such as the tail of the container's console log. */
  detail: string | undefined;
  /** The lifecycle operation that failed, for example `restart`. */
  operation: string;
}

export interface SandboxAttributes {
  /** The sandbox's id: 10 lowercase letters and digits, also its URL's DNS label. */
  sandboxId: string;
  /** The sandbox's label, or `undefined` when it has none. */
  name: string | undefined;
  /** `running`, `sleeping`, `stopped`, `failed`, or a transitional state. */
  state: SandboxState;
  /**
   * The sandbox's URL, `https://{sandboxId}.agent37.app`, routed to the
   * default port of the template it was created from. Requests need the
   * workspace key as `X-Agent37-Key`. With `main`, the program port's URL,
   * `https://{sandboxId}-{port}.agent37.app`, or with `public` its public
   * URL, which needs no key.
   */
  url: string;
  /** The URL mirrored under each of the workspace's active custom domains. */
  domainUrls: string[];
  /** Why the most recent lifecycle operation failed, or `undefined`. */
  statusReason: SandboxStatusReason | undefined;
  /** The template the sandbox runs, with its version pin when it has one. */
  template: string;
  /** The workspace template revision installed; `undefined` for system templates. */
  templateRevision: number | undefined;
  /** The image's public source reference, `undefined` for a cloud-built image. */
  imageRef: string | undefined;
  /** The `sha256:...` digest of the image the sandbox runs. */
  imageDigest: string | undefined;
  /** `default`, `vm` or `performance`. */
  type: SandboxType;
  /** `us`, `eu` or `ap-south`. */
  region: SandboxRegion;
  /** The folder the disk is mounted at. */
  mountPath: string;
  /** vCPUs, and memory and disk in GB. */
  resources: { cpu: number; memoryGB: number; diskGB: number };
  /** The sandbox's public ports, including ones the template creates. */
  publicPorts: SandboxPublicPort[];
  /** Your metadata, without Alchemy's ownership keys. */
  metadata: Record<string, string>;
  /** Whether the sandbox sleeps when idle. */
  autoSleep: boolean;
  /** How long the sandbox must be idle before it sleeps, in seconds. */
  idleTimeoutSeconds: number;
  /** How long the sandbox may stay asleep or stopped before it is deleted, in seconds. */
  autoDeleteSeconds: number | undefined;
  /** Where the sandbox can connect. */
  network: Agent37.InstanceNetwork;
  /** The monthly cap on managed usage, in micro-USD. */
  monthlyBudget: number;
  /** Whether the workspace balance went negative and the sandbox was suspended. */
  pastDue: boolean;
  /** Creation time, in epoch seconds. */
  created: number;
  /**
   * A hash of the environment Alchemy last sent, since Agent37 never
   * returns it. `undefined` for a sandbox Alchemy did not configure.
   */
  envHash: string | undefined;
  /** The names of the environment variables Alchemy last sent. */
  envKeys: string[] | undefined;
  /** The program the sandbox runs, for a sandbox with `main`. */
  program: SandboxProgram | undefined;
}

export interface Sandbox<Env extends SandboxEnv = SandboxEnv> extends Resource<
  "Agent37.Sandbox",
  SandboxProps<Env>,
  SandboxAttributes,
  SandboxBinding,
  Providers,
  { sandboxId: string }
> {}

export type SandboxServices = ServerHost;

export type SandboxShape = Main<SandboxServices>;

export type SandboxRuntimeContext = HostRuntimeContext;

const SandboxResource = Resource<Sandbox>("Agent37.Sandbox");

/**
 * An Agent37 sandbox: a persistent, isolated computer built from a template,
 * with an authenticated HTTPS URL for every port. It keeps its disk across
 * restarts, sleeps, stops and template changes.
 *
 * Name, metadata, environment, auto-sleep, auto-delete, network, template,
 * shape and budget update in place, keeping the sandbox's id and URL. A new
 * `type`, `region` or `mountPath`, or a smaller disk, replaces the sandbox,
 * which deletes the old one with its disk.
 *
 * Alchemy writes `alchemy::stack`, `alchemy::stage` and `alchemy::id` into
 * the sandbox's `metadata` to recognise the sandboxes it owns, and finds an
 * owned sandbox by them before it creates one. With an explicit `name`, a
 * single sandbox of that name that Alchemy doesn't own is taken over only
 * with `--adopt` or `adopt(true)`. A sandbox the platform put
 * to sleep, or that you stopped, stays that way across deploys.
 *
 * With `main`, the sandbox runs a program. Alchemy bundles it, has Agent37
 * build it into a template the sandbox owns, and serves it on `port`. A code
 * change builds a new revision and moves the sandbox onto it in place;
 * deleting the sandbox deletes its template. A deploy returns once the
 * program answers, except on a sandbox left asleep or stopped, which no
 * deploy wakes just to check it. The process gets the sandbox's `env`, its bindings' env,
 * `PORT`, `HOST=0.0.0.0`, and `ALCHEMY_STACK_NAME`, `ALCHEMY_STAGE` and
 * `ALCHEMY_PHASE=runtime`.
 *
 * ### Creating a Sandbox
 * **Example:** A plain Linux sandbox
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 *
 * const box = yield* Agent37.Sandbox("Box", {});
 * ```
 *
 * **Example:** An agent that sleeps when idle and has a spending cap
 * ```typescript
 * const agent = yield* Agent37.Sandbox("Agent", {
 *   template: "agent37-hermes",
 *   resources: { cpu: 4, memory: "8 GB", disk: "20 GB" },
 *   autoSleep: true,
 *   idleTimeout: "30 minutes",
 *   monthlyBudget: 5_000_000,
 * });
 * ```
 *
 * ### Configuring the Container
 * **Example:** Environment variables and a restricted network
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Config from "effect/Config";
 *
 * const token = yield* Config.Redacted("GITHUB_TOKEN");
 * const worker = yield* Agent37.Sandbox("Worker", {
 *   env: {
 *     LOG_LEVEL: "info",
 *     GITHUB_TOKEN: token,
 *   },
 *   network: { allow: ["github.com", "*.githubusercontent.com"] },
 *   metadata: { team: "platform" },
 * });
 * ```
 *
 * ### Moving to Another Template
 * **Example:** Pin a template version, keeping the sandbox and its data
 * ```typescript
 * const box = yield* Agent37.Sandbox("Box", {
 *   template: "agent37-base@2026.10.24a",
 *   mountPath: "/home/node/work",
 * });
 * ```
 *
 * ### Effect Program
 * **Example:** An HTTP server on a public port
 * ```typescript
 * // src/Api.ts
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Config from "effect/Config";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class Api extends Agent37.Sandbox<Api>()(
 *   "Api",
 *   { main: import.meta.url, public: true, env: { GREETING: "hello" } },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const greeting = yield* Config.String("GREETING");
 *         return yield* HttpServerResponse.json({ greeting });
 *       }).pipe(Effect.orDie),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ```typescript
 * // alchemy.run.ts
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Alchemy from "alchemy";
 * import * as Effect from "effect/Effect";
 * import Api from "./src/Api.ts";
 *
 * export default Alchemy.Stack(
 *   "App",
 *   { providers: Agent37.providers() },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     return { url: api.url };
 *   }),
 * );
 * ```
 *
 * ### Async Program
 * **Example:** A plain Node server, no Effect
 * ```typescript
 * // alchemy.run.ts
 * import * as Agent37 from "@alchemy.run/agent37";
 *
 * export const Api = Agent37.Sandbox("Api", {
 *   main: "./src/api.ts",
 *   env: { GREETING: "hello" },
 * });
 * export type ApiEnv = Agent37.InferEnv<typeof Api>;
 * ```
 *
 * ```typescript
 * // src/api.ts
 * import { createServer } from "node:http";
 * import type { ApiEnv } from "../alchemy.run.ts";
 *
 * const env = process.env as unknown as ApiEnv;
 *
 * createServer((_request, response) => response.end(env.GREETING)).listen(
 *   Number(process.env.PORT),
 *   "0.0.0.0",
 * );
 * ```
 *
 * ### Bindings in the Program
 * **Example:** A program that creates sandboxes of its own
 * ```typescript
 * import * as Agent37 from "@alchemy.run/agent37";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class Dispatcher extends Agent37.Sandbox<Dispatcher>()(
 *   "Dispatcher",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const sandboxes = yield* Agent37.CreateSandbox();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const box = yield* Effect.acquireRelease(sandboxes.create(), (created) =>
 *           Effect.ignore(created.delete()),
 *         );
 *         const version = yield* box.exec("node --version");
 *         return yield* HttpServerResponse.json(version);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Agent37.CreateSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Packaging the Program
 * **Example:** Run the program on Bun
 * ```typescript
 * export const Api = Agent37.Sandbox("Api", {
 *   main: "./src/api.ts",
 *   runtime: "bun1.3",
 * });
 * ```
 *
 * **Example:** A base image of your own and bundler options
 * ```typescript
 * export const Api = Agent37.Sandbox("Api", {
 *   main: "./src/api.ts",
 *   image: "node:24-bookworm",
 *   build: {
 *     input: { transform: { define: { __VERSION__: JSON.stringify("1.4.0") } } },
 *   },
 * });
 * ```
 *
 * **Example:** A program that listens on another port
 * ```typescript
 * export const Api = Agent37.Sandbox("Api", {
 *   main: "./src/api.ts",
 *   port: 8080,
 * });
 * ```
 *
 * ### Public URLs
 * **Example:** Open the program to anyone
 * ```typescript
 * export const Site = Agent37.Sandbox("Site", {
 *   main: "./src/site.ts",
 *   public: true,
 * });
 * // Site's url is https://p3000-{sandboxId}.agent37.app and needs no key.
 * ```
 *
 * **Example:** Call a private program with the workspace key
 * ```typescript
 * import * as Config from "effect/Config";
 * import * as HttpClient from "effect/http/HttpClient";
 * import * as HttpClientRequest from "effect/http/HttpClientRequest";
 * import * as Redacted from "effect/Redacted";
 *
 * const api = yield* Api;
 * const key = yield* Config.Redacted("AGENT37_API_KEY");
 * const response = yield* HttpClient.execute(
 *   HttpClientRequest.get(api.url).pipe(
 *     HttpClientRequest.setHeader("X-Agent37-Key", Redacted.value(key)),
 *   ),
 * );
 * ```
 *
 * ### Referencing a Sandbox the Stack Doesn't Manage
 * **Example:** Look one up by id
 * ```typescript
 * const shared = Agent37.Sandbox.lookup({ sandboxId: "k3m9x2p7qa" });
 * ```
 *
 * @resource
 * @product Sandbox
 */
export const Sandbox: {
  <const Env extends SandboxEnv, PropsReq = never>(
    id: string,
    props:
      | InputProps<SandboxProps<Env>>
      | Effect.Effect<InputProps<SandboxProps<Env>>, never, PropsReq>,
  ): Effect.Effect<Sandbox<Env>, never, Providers | PropsReq>;
} & Platform<Sandbox, SandboxServices, SandboxShape, SandboxRuntimeContext> & {
    readonly lookup: ReturnType<typeof Resource<Sandbox>>["lookup"];
  } = Object.assign(
  Platform("Agent37.Sandbox", {
    createRuntimeContext: createHostRuntimeContext("Agent37.Sandbox"),
    sandbox: {},
  }),
  { lookup: (props: { sandboxId: string }) => SandboxResource.lookup(props) },
);

export class SandboxFailed extends Data.TaggedError("Agent37.SandboxFailed")<{
  readonly sandboxId: string;
  readonly code: string;
  readonly reason: string;
  readonly detail: string | undefined;
}> {
  override get message() {
    return `The sandbox ${this.sandboxId} failed (${this.code}): ${this.reason}${this.detail === undefined ? "" : `\n${this.detail}`}`;
  }
}

export class SandboxInvalidProp extends Data.TaggedError("Agent37.SandboxInvalidProp")<{
  readonly prop: string;
  readonly reason: string;
}> {
  override get message() {
    return `Agent37.Sandbox \`${this.prop}\` ${this.reason}`;
  }
}

export class SandboxDiskShrink extends Data.TaggedError("Agent37.SandboxDiskShrink")<{
  readonly sandboxId: string;
  readonly diskGB: number;
  readonly desiredGB: number;
}> {
  override get message() {
    return `The sandbox ${this.sandboxId} has a ${this.diskGB} GB disk, which cannot shrink to ${this.desiredGB} GB.`;
  }
}

export class SandboxProgramNotReady extends Data.TaggedError("Agent37.SandboxProgramNotReady")<{
  readonly sandboxId: string;
  readonly port: number;
  readonly status: number | undefined;
}> {
  override get message() {
    return `The program in sandbox ${this.sandboxId} did not answer on port ${this.port}${this.status === undefined ? "" : ` (last status ${this.status})`}.`;
  }
}

export class SandboxPublicPortTaken extends Data.TaggedError("Agent37.SandboxPublicPortTaken")<{
  readonly sandboxId: string;
  readonly port: number;
  readonly prefix: string | undefined;
}> {
  override get message() {
    return `Port ${this.port} of sandbox ${this.sandboxId} already has a public port Alchemy did not create (${this.prefix === undefined ? "a random hostname" : `prefix ${this.prefix}`}); delete it or set \`public: false\`.`;
  }
}

const DEFAULT_TEMPLATE = "agent37-base";
const DEFAULT_IDLE_TIMEOUT_SECONDS = 900;
const DEFAULT_PORT = 3000;
const PUBLIC_PORT_LABEL = "alchemy";
const PROGRAM_TEMPLATE_KEY = `${ALCHEMY_METADATA_PREFIX}template`;
const EDGE_UNAVAILABLE: ReadonlySet<number> = new Set([502, 503, 504]);
const LIFECYCLE_BUDGET = { spacing: "3 seconds", times: 60 } as const;
const PROBE_TIMEOUT = "10 seconds";
const PROBE_SPACING = "1500 millis";
const PROBE_TIMES = 40;

const programDescription = (hash: string) => `alchemy-program:${hash}`;

const AGENT37_CAPABILITIES: BuildPlan.Capabilities = {
  target: "Agent37.Sandbox",
  buildArgs: false,
  platforms: ["linux/amd64"],
};

const bootstrapEntry =
  (handler: string) =>
  (importPath: string): string =>
    `
import { bootstrap } from "@alchemy.run/agent37/Bootstrap";
import { ${handler} as entrypoint } from ${JSON.stringify(importPath)};

await bootstrap(entrypoint);
`;

const SETTLED: ReadonlySet<SandboxState> = new Set(["running", "sleeping", "stopped", "failed"]);
const GONE: ReadonlySet<SandboxState> = new Set(["deleting", "deleted"]);

const wholeGigabytes = (input: ByteSize.Input) =>
  Option.getOrUndefined(
    ByteSize.fromInput(input).pipe(
      Option.map((size) => ByteSize.toUnit(size, "GB")),
      Option.filter((gigabytes) => Number.isInteger(gigabytes) && gigabytes > 0),
    ),
  );

const wholeSeconds = (input: Duration.Input) =>
  Option.getOrUndefined(
    Duration.fromInput(input).pipe(
      Option.map(Duration.toSeconds),
      Option.filter((seconds) => Number.isInteger(seconds) && seconds > 0),
    ),
  );

const gigabytesOf = (prop: string, input: ByteSize.Input | undefined) => {
  if (input === undefined) return Effect.succeed(undefined);
  const gigabytes = wholeGigabytes(input);
  return gigabytes === undefined
    ? Effect.fail(new SandboxInvalidProp({ prop, reason: "must be a whole number of GB" }))
    : Effect.succeed(gigabytes);
};

const secondsOf = (prop: string, input: Duration.Input | undefined) => {
  if (input === undefined) return Effect.succeed(undefined);
  const seconds = wholeSeconds(input);
  return seconds === undefined
    ? Effect.fail(new SandboxInvalidProp({ prop, reason: "must be a whole number of seconds" }))
    : Effect.succeed(seconds);
};

const envValue = (value: unknown): string | Redacted.Redacted<string> =>
  typeof value === "string"
    ? value
    : Redacted.isRedacted(value)
      ? Redacted.make(String(Redacted.value(value)))
      : JSON.stringify(value);

const plainValue = (value: string | Redacted.Redacted<string>) =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

const bindingEnv = (bindings: ReadonlyArray<ResourceBinding<SandboxBinding>>) =>
  bindings
    .filter(
      (binding: ResourceBinding<SandboxBinding> & { action?: string }) =>
        binding.action !== "delete",
    )
    .reduce<Record<string, unknown>>((env, binding) => ({ ...env, ...binding.data?.env }), {});

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

const normalizedNetwork = (network: Agent37.InstanceNetwork) =>
  typeof network === "string"
    ? network
    : {
        allow: network.allow.map((entry) => {
          const lower = entry.toLowerCase();
          return IPV4.test(lower) ? `${lower}/32` : lower;
        }),
      };

const sandboxName = (id: string, name: string | undefined) =>
  name !== undefined ? Effect.succeed(name) : createPhysicalName({ id, maxLength: 60 });

const checkProgramProps = (news: SandboxProps) =>
  news.main !== undefined && news.template !== undefined
    ? Effect.fail(
        new SandboxInvalidProp({
          prop: "template",
          reason:
            "cannot be set with `main`, which builds the sandbox's own template; set `image` for the program's base",
        }),
      )
    : Effect.void;

const desiredState = Effect.fn(function* (
  id: string,
  instanceId: string,
  news: SandboxProps,
  bindings: ReadonlyArray<ResourceBinding<SandboxBinding>>,
  program: { template: string; env: Record<string, string> } | undefined,
) {
  const reserved = reservedMetadataKeys(news.metadata);
  if (reserved.length > 0) {
    return yield* new SandboxInvalidProp({
      prop: "metadata",
      reason: `keys ${reserved.join(", ")} use Alchemy's alchemy:: prefix; rename them`,
    });
  }
  const env = Object.fromEntries(
    Object.entries({ ...bindingEnv(bindings), ...program?.env, ...news.env }).map(
      ([key, value]) => [key, envValue(value)],
    ),
  );
  const plainEnv = Object.fromEntries(
    Object.entries(env).map(([key, value]) => [key, plainValue(value)]),
  );
  return {
    name: yield* sandboxName(id, news.name),
    template: program?.template ?? news.template ?? DEFAULT_TEMPLATE,
    metadata: {
      ...news.metadata,
      ...(yield* ownershipMetadata(id, instanceId)),
      ...(program === undefined ? {} : { [PROGRAM_TEMPLATE_KEY]: program.template }),
    },
    env,
    envHash: yield* sha256Object(plainEnv),
    envKeys: Object.keys(env).sort(),
    autoSleep: news.autoSleep ?? false,
    idleTimeoutSeconds:
      (yield* secondsOf("idleTimeout", news.idleTimeout)) ?? DEFAULT_IDLE_TIMEOUT_SECONDS,
    autoDeleteSeconds: (yield* secondsOf("autoDelete", news.autoDelete)) ?? null,
    network: news.network ?? "allow-all",
    monthlyBudget: news.monthlyBudget ?? 0,
    resources: {
      cpu: news.resources?.cpu,
      memory: yield* gigabytesOf("resources.memory", news.resources?.memory),
      disk: yield* gigabytesOf("resources.disk", news.resources?.disk),
    },
  };
});

type Desired = Effect.Success<ReturnType<typeof desiredState>>;

const observeById = (sandboxId: string) =>
  Agent37.getInstance({ id: sandboxId }).pipe(
    Effect.map((instance) => (GONE.has(instance.status) ? undefined : instance)),
    Effect.catchTag("ResourceNotFound", () => Effect.undefined),
  );

const observeOwned = Effect.fn(function* (id: string, instanceId: string) {
  const { data } = yield* Agent37.listInstances({});
  for (const instance of data) {
    if (
      !GONE.has(instance.status) &&
      isGeneration(instance.metadata, instanceId) &&
      (yield* hasOwnershipMetadata(id, instance.metadata))
    ) {
      return instance;
    }
  }
  return undefined;
});

const programTemplateOf = (instance: Agent37.Instance | undefined) => {
  const name = instance?.metadata?.[PROGRAM_TEMPLATE_KEY];
  return typeof name === "string" ? name : undefined;
};

const observeNamed = Effect.fn(function* (name: string) {
  const { data } = yield* Agent37.listInstances({});
  const named = data.filter((instance) => !GONE.has(instance.status) && instance.name === name);
  return named.length === 1 ? named[0] : undefined;
});

const settledInstance = (
  sandboxId: string,
  budget?: { readonly spacing: Duration.Input; readonly times: number },
) =>
  waitUntilSettled({
    resource: `The sandbox ${sandboxId}`,
    observe: Agent37.getInstance({ id: sandboxId }),
    settled: (instance) => SETTLED.has(instance.status),
    state: (instance) => instance.status,
    ...budget,
  });

const failureOf = (instance: Agent37.Instance) =>
  new SandboxFailed({
    sandboxId: instance.id,
    code: instance.status_reason?.code ?? "failed",
    reason: instance.status_reason?.message ?? "the sandbox failed",
    detail: instance.status_reason?.detail,
  });

const settle = (
  sandboxId: string,
  budget?: { readonly spacing: Duration.Input; readonly times: number },
) =>
  settledInstance(sandboxId, budget).pipe(
    Effect.flatMap((instance) =>
      instance.status === "failed" ? Effect.fail(failureOf(instance)) : Effect.succeed(instance),
    ),
  );

const recoverFailed = Effect.fn(function* (instance: Agent37.Instance) {
  if (instance.status !== "failed") return instance;
  yield* Agent37.startInstance({ id: instance.id }).pipe(
    Effect.catch(() => Effect.fail(failureOf(instance))),
  );
  return yield* settle(instance.id, LIFECYCLE_BUDGET);
});

const ensureAwake = Effect.fn(function* (sandboxId: string) {
  const current = yield* settle(sandboxId);
  if (current.status === "running") return;
  yield* Agent37.startInstance({ id: sandboxId });
  yield* settle(sandboxId, LIFECYCLE_BUDGET);
});

const restoreState = Effect.fn(function* (sandboxId: string, prior: SandboxState) {
  const current = yield* settle(sandboxId, LIFECYCLE_BUDGET);
  if (current.status === prior) return current;
  if (prior === "sleeping") yield* Agent37.sleepInstance({ id: sandboxId });
  if (prior === "stopped") yield* Agent37.stopInstance({ id: sandboxId });
  return yield* settle(sandboxId, LIFECYCLE_BUDGET);
});

const waitUntilGone = (sandboxId: string) =>
  waitUntilSettled({
    resource: `The sandbox ${sandboxId}`,
    observe: observeById(sandboxId),
    settled: (instance) => instance === undefined,
    state: (instance) => instance?.status ?? "deleted",
  });

const deleteInstance = (sandboxId: string) =>
  Agent37.deleteInstance({ id: sandboxId }).pipe(
    Effect.catchTag("ResourceNotFound", () => Effect.void),
    Effect.andThen(waitUntilGone(sandboxId)),
  );

const metadataPatch = (
  instance: Agent37.Instance,
  desired: Desired,
): Agent37.EditInstanceRequestMetadataMap => ({
  ...Object.fromEntries(
    Object.keys(stringMetadata(instance.metadata))
      .filter((key) => !(key in desired.metadata))
      .map((key) => [key, null]),
  ),
  ...desired.metadata,
});

const editFields = (
  desired: Desired,
  instance: Agent37.Instance,
  env: Agent37.EditInstanceRequestEnvMap | undefined,
): Omit<Agent37.EditInstanceRequest, "id"> => ({
  ...(instance.name === desired.name ? {} : { name: desired.name }),
  ...(deepEqual(stringMetadata(instance.metadata), desired.metadata)
    ? {}
    : { metadata: metadataPatch(instance, desired) }),
  ...(env === undefined ? {} : { env }),
  ...(instance.auto_sleep === desired.autoSleep ? {} : { auto_sleep: desired.autoSleep }),
  ...(instance.idle_timeout_seconds === desired.idleTimeoutSeconds
    ? {}
    : { idle_timeout_seconds: desired.idleTimeoutSeconds }),
  ...(instance.auto_delete_seconds === desired.autoDeleteSeconds
    ? {}
    : { auto_delete_seconds: desired.autoDeleteSeconds }),
  ...(deepEqual(normalizedNetwork(instance.network), normalizedNetwork(desired.network))
    ? {}
    : { network: desired.network }),
});

const resizeFields = (desired: Desired, instance: Agent37.Instance) => ({
  ...(desired.resources.cpu === undefined || desired.resources.cpu === instance.resources.cpu
    ? {}
    : { cpu: desired.resources.cpu }),
  ...(desired.resources.memory === undefined ||
  desired.resources.memory === instance.resources.memory
    ? {}
    : { memory: desired.resources.memory }),
  ...(desired.resources.disk === undefined || desired.resources.disk === instance.resources.disk
    ? {}
    : { disk: desired.resources.disk }),
});

const toAttributes = (
  instance: Agent37.Instance,
  budget: Agent37.InstanceBudget,
  env: { envHash: string; envKeys: string[] } | undefined,
  program?: { program: SandboxProgram; url: string },
): SandboxAttributes => ({
  sandboxId: instance.id,
  name: instance.name ?? undefined,
  state: instance.status,
  url: program?.url ?? instance.url,
  domainUrls: instance.domain_urls,
  statusReason:
    instance.status_reason === null
      ? undefined
      : {
          code: instance.status_reason.code,
          message: instance.status_reason.message,
          detail: instance.status_reason.detail,
          operation: instance.status_reason.operation,
        },
  template: instance.template,
  templateRevision: instance.template_revision ?? undefined,
  imageRef: instance.image_ref ?? undefined,
  imageDigest: instance.image_digest ?? undefined,
  type: instance.type,
  region: instance.region,
  mountPath: instance.mount_path,
  resources: {
    cpu: instance.resources.cpu,
    memoryGB: instance.resources.memory,
    diskGB: instance.resources.disk,
  },
  publicPorts: instance.public_ports.map((publicPort) => ({
    port: publicPort.port,
    url: Redacted.isRedacted(publicPort.url) ? publicPort.url : Redacted.make(publicPort.url),
    prefix: publicPort.prefix ?? undefined,
    label: publicPort.label ?? undefined,
  })),
  metadata: userMetadata(instance.metadata),
  autoSleep: instance.auto_sleep,
  idleTimeoutSeconds: instance.idle_timeout_seconds,
  autoDeleteSeconds: instance.auto_delete_seconds ?? undefined,
  network: instance.network,
  monthlyBudget: budget.monthly_cap_micros,
  pastDue: instance.past_due,
  created: instance.created,
  envHash: env?.envHash,
  envKeys: env?.envKeys,
  program: program?.program,
});

const attributesOf = Effect.fn(function* (
  instance: Agent37.Instance,
  env: { envHash: string; envKeys: string[] } | undefined,
  program?: { program: SandboxProgram; url: string },
) {
  const budget = yield* Agent37.getInstanceBudget({ id: instance.id });
  return toAttributes(instance, budget, env, program);
});

const storedProgram = (output: SandboxAttributes | undefined, sandboxId: string) =>
  output?.sandboxId === sandboxId && output.program !== undefined
    ? { program: output.program, url: output.url }
    : undefined;

const observeTemplate = (name: string) =>
  Agent37.getTemplate({ name }).pipe(
    Effect.map((template): Agent37.Template | undefined => template),
    Effect.catchTag("ResourceNotFound", () => Effect.undefined),
  );

const prepareProgram = Effect.fn(function* (news: SandboxProps & { main: string }, port: number) {
  const plan = yield* BuildPlan.plan(
    {
      main: news.main,
      image: news.image,
      runtime: news.runtime,
      handler: news.handler,
      build: news.build,
    },
    {
      capabilities: AGENT37_CAPABILITIES,
      port,
      bootstrap: news.isExternal ? undefined : bootstrapEntry(news.handler ?? "default"),
    },
  );
  return { plan, command: [...(BuildPlan.startCommand(plan) ?? [])] };
});

const ensureProgramTemplate = Effect.fn(function* (options: {
  readonly name: string;
  readonly news: SandboxProps & { main: string };
  readonly port: number;
  readonly note: (message: string) => Effect.Effect<void>;
}) {
  const { plan, command } = yield* prepareProgram(options.news, options.port);
  const name = options.name;
  const description = programDescription(plan.hash);
  const observed = yield* observeTemplate(name);
  let template = observed;
  if (template === undefined || template.description !== description) {
    yield* options.note(`Building template ${name} for the program...`);
    const tarball = yield* Effect.scoped(packPlanContext(plan));
    yield* runTemplateBuild({ name, tarball, defaultPort: options.port, description });
    template = yield* publishedTemplate(name);
  }
  const entrypoint = command.length === 0 ? null : command;
  const fields = {
    ...(template.default_port === options.port ? {} : { default_port: options.port }),
    ...(deepEqual(template.entrypoint ?? null, entrypoint) ? {} : { entrypoint }),
  };
  if (Object.keys(fields).length > 0) {
    template = yield* Agent37.updateTemplate({ name, ...fields });
  }
  return { template, hash: plan.hash, command, fresh: observed === undefined };
});

const deleteOwnedTemplate = (name: string) =>
  Agent37.deleteTemplate({ name }).pipe(Effect.catchTag("ResourceNotFound", () => Effect.void));

const ownsPublicPort = (entry: Agent37.InstancePublicPort) =>
  entry.label === PUBLIC_PORT_LABEL && entry.prefix === `p${entry.port}`;

const ownedPublicPort = (sandboxId: string, port: number, entry: Agent37.InstancePublicPort) =>
  ownsPublicPort(entry)
    ? Effect.succeed(entry)
    : Effect.fail(
        new SandboxPublicPortTaken({ sandboxId, port, prefix: entry.prefix ?? undefined }),
      );

const syncPublicPort = Effect.fn(function* (sandboxId: string, port: number | undefined) {
  const { data } = yield* Agent37.listInstancePublicPorts({ id: sandboxId });
  for (const stale of data.filter((entry) => ownsPublicPort(entry) && entry.port !== port)) {
    yield* Agent37.deleteInstancePublicPort({ id: sandboxId, port: stale.port }).pipe(
      Effect.catchTag("ResourceNotFound", () => Effect.void),
    );
  }
  if (port === undefined) return undefined;
  const existing = data.find((entry) => entry.port === port);
  if (existing !== undefined) return yield* ownedPublicPort(sandboxId, port, existing);
  return yield* Agent37.createInstancePublicPort({
    id: sandboxId,
    port,
    prefix: `p${port}`,
    label: PUBLIC_PORT_LABEL,
  }).pipe(
    Effect.catchTag("PublicPortExists", () =>
      Agent37.listInstancePublicPorts({ id: sandboxId }).pipe(
        Effect.flatMap(({ data }) => {
          const raced = data.find((entry) => entry.port === port);
          return raced === undefined
            ? Effect.fail(new SandboxPublicPortTaken({ sandboxId, port, prefix: undefined }))
            : ownedPublicPort(sandboxId, port, raced);
        }),
      ),
    ),
  );
});

const portUrl = (instance: Agent37.Instance, port: number) =>
  instance.url.replace(`//${instance.id}.`, `//${instance.id}-${port}.`);

const EdgeError = Schema.Struct({ error: Schema.String });

const edgeErrorOf = Effect.fn(function* (response: HttpClientResponse.HttpClientResponse) {
  if (response.status !== 401) return undefined;
  const body = yield* HttpClientResponse.schemaBodyJson(EdgeError)(response).pipe(Effect.result);
  return Result.isSuccess(body) ? body.success.error : undefined;
});

const answeredByEdge = (probe: { status: number; edgeError: string | undefined }) =>
  EDGE_UNAVAILABLE.has(probe.status) ||
  (probe.status === 401 && probe.edgeError === "invalid_api_key");

const awaitProgram = Effect.fn(function* (options: {
  readonly sandboxId: string;
  readonly port: number;
  readonly url: string;
  readonly authenticated: boolean;
}) {
  const http = yield* HttpClient.HttpClient;
  const credentials = yield* Credentials;
  const { apiKey } = yield* credentials;
  const request = HttpClientRequest.get(options.url).pipe(
    HttpClientRequest.setHeaders(
      options.authenticated ? { "X-Agent37-Key": Redacted.value(apiKey) } : {},
    ),
  );
  const last = yield* http.execute(request).pipe(
    Effect.flatMap((response) =>
      edgeErrorOf(response).pipe(
        Effect.map((edgeError) => ({ status: response.status, edgeError })),
      ),
    ),
    Effect.timeout(PROBE_TIMEOUT),
    Effect.result,
    Effect.map((result) => (Result.isSuccess(result) ? result.success : undefined)),
    Effect.repeat({
      schedule: Schedule.spaced(PROBE_SPACING),
      until: (probe) => probe !== undefined && !answeredByEdge(probe),
      times: PROBE_TIMES,
    }),
  );
  if (last === undefined || answeredByEdge(last)) {
    return yield* new SandboxProgramNotReady({
      sandboxId: options.sandboxId,
      port: options.port,
      status: last?.status,
    });
  }
});

const storedEnv = (output: SandboxAttributes | undefined, sandboxId: string) =>
  output?.sandboxId === sandboxId && output.envHash !== undefined && output.envKeys !== undefined
    ? { envHash: output.envHash, envKeys: output.envKeys }
    : undefined;

const replaces = (news: SandboxProps, olds: SandboxProps, output: SandboxAttributes | undefined) =>
  (news.type ?? "default") !== (output?.type ?? olds.type ?? "default") ||
  (news.region ?? "us") !== (output?.region ?? olds.region ?? "us") ||
  (news.mountPath === undefined
    ? olds.mountPath !== undefined
    : news.mountPath !== (output?.mountPath ?? olds.mountPath));

const shrinksDisk = (
  news: SandboxProps,
  olds: SandboxProps,
  output: SandboxAttributes | undefined,
) => {
  const desired =
    news.resources?.disk === undefined ? undefined : wholeGigabytes(news.resources.disk);
  const current =
    output?.resources.diskGB ??
    (olds.resources?.disk === undefined ? undefined : wholeGigabytes(olds.resources.disk));
  return desired !== undefined && current !== undefined && desired < current;
};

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
        stables: ["sandboxId", "type", "region", "mountPath", "created"],

        diff: Effect.fn(function* ({ news, olds, output }) {
          if (
            ("type" in news && !isResolved(news.type)) ||
            ("region" in news && !isResolved(news.region)) ||
            ("mountPath" in news && !isResolved(news.mountPath))
          ) {
            return { action: "replace" } as const;
          }
          if (!isResolved(news)) return undefined;
          if (replaces(news, olds, output) || shrinksDisk(news, olds, output)) {
            return { action: "replace" } as const;
          }
          if (output === undefined) return undefined;
          if (news.main === undefined) {
            return output.program === undefined ? undefined : ({ action: "update" } as const);
          }
          if (output.program === undefined) return { action: "update" } as const;
          const { plan } = yield* prepareProgram(
            { ...news, main: news.main },
            news.port ?? DEFAULT_PORT,
          );
          return plan.hash === output.program.hash ? undefined : ({ action: "update" } as const);
        }),

        read: Effect.fn(function* ({ id, instanceId, olds, output }) {
          if (output === undefined) {
            const owned = yield* observeOwned(id, instanceId);
            if (owned !== undefined) return yield* attributesOf(owned, undefined);
            const named = olds.name === undefined ? undefined : yield* observeNamed(olds.name);
            if (named === undefined || (yield* hasOwnershipMetadata(id, named.metadata))) {
              return undefined;
            }
            return Unowned(yield* attributesOf(named, undefined));
          }
          const instance = yield* observeById(output.sandboxId);
          if (instance === undefined) return undefined;
          const attributes = yield* attributesOf(
            instance,
            storedEnv(output, instance.id),
            storedProgram(output, instance.id),
          );
          return (yield* hasOwnershipMetadata(id, instance.metadata))
            ? attributes
            : Unowned(attributes);
        }),

        lookup: Effect.fn(function* ({ sandboxId }) {
          const instance = yield* observeById(sandboxId);
          return instance === undefined ? undefined : yield* attributesOf(instance, undefined);
        }),

        list: Effect.fn(function* () {
          const { data } = yield* Agent37.listInstances({});
          const owned = data.filter(
            (instance) => !GONE.has(instance.status) && isAlchemyOwned(instance.metadata),
          );
          return yield* Effect.forEach(owned, (instance) => attributesOf(instance, undefined));
        }),

        reconcile: Effect.fn(function* ({ id, instanceId, news, olds, output, bindings, session }) {
          yield* checkProgramProps(news);
          const port = news.port ?? DEFAULT_PORT;
          const programTemplate =
            news.main === undefined
              ? undefined
              : (output?.program?.template ?? (yield* generatedTemplateName(id)));
          const desired = yield* desiredState(
            id,
            instanceId,
            news,
            bindings,
            programTemplate === undefined
              ? undefined
              : { template: programTemplate, env: { ...alchemyEnv, PORT: String(port) } },
          );
          const built =
            news.main === undefined || programTemplate === undefined
              ? undefined
              : yield* ensureProgramTemplate({
                  name: programTemplate,
                  news: { ...news, main: news.main },
                  port,
                  note: session.note,
                });

          let observed =
            (output === undefined ? undefined : yield* observeById(output.sandboxId)) ??
            (yield* observeOwned(id, instanceId));

          if (
            observed?.status === "failed" &&
            olds === undefined &&
            isGeneration(observed.metadata, instanceId) &&
            (yield* hasOwnershipMetadata(id, observed.metadata))
          ) {
            yield* session.note(`Deleting sandbox ${observed.id}, which failed to start...`);
            yield* deleteInstance(observed.id);
            observed = undefined;
          }

          if (observed === undefined) {
            yield* session.note(`Creating sandbox ${desired.name}...`);
          }
          const ensured =
            observed ??
            (yield* withoutRetries(
              Agent37.createInstance({
                name: desired.name,
                template: desired.template,
                ...(news.type === undefined ? {} : { type: news.type }),
                ...(news.region === undefined ? {} : { region: news.region }),
                ...(news.mountPath === undefined ? {} : { mount_path: news.mountPath }),
                resources: desired.resources,
                metadata: desired.metadata,
                env: desired.env,
                auto_sleep: desired.autoSleep,
                idle_timeout_seconds: desired.idleTimeoutSeconds,
                auto_delete_seconds: desired.autoDeleteSeconds,
                network: desired.network,
                budget: { monthly_cap_micros: desired.monthlyBudget },
              }),
            ).pipe(
              Effect.catch((error) =>
                observeOwned(id, instanceId).pipe(
                  Effect.flatMap((found) =>
                    found === undefined ? Effect.fail(error) : Effect.succeed(found),
                  ),
                ),
              ),
              Effect.tapError(() =>
                built?.fresh === true
                  ? deleteOwnedTemplate(built.template.name).pipe(Effect.ignore)
                  : Effect.void,
              ),
            ));
          const sandboxId = ensured.id;
          const settled = yield* settledInstance(sandboxId, LIFECYCLE_BUDGET);
          let instance = yield* recoverFailed(settled);
          const prior = instance.status;

          if (
            desired.resources.disk !== undefined &&
            desired.resources.disk < instance.resources.disk
          ) {
            return yield* new SandboxDiskShrink({
              sandboxId,
              diskGB: instance.resources.disk,
              desiredGB: desired.resources.disk,
            });
          }

          const stored = observed === undefined ? desired : storedEnv(output, sandboxId);
          const envPatch = {
            ...Object.fromEntries(
              (stored?.envKeys ?? [])
                .filter((key) => !(key in desired.env))
                .map((key) => [key, null]),
            ),
            ...desired.env,
          };
          const envChanged =
            stored?.envHash !== desired.envHash && Object.keys(envPatch).length > 0;
          const env = envChanged ? envPatch : undefined;

          const edit = editFields(desired, instance, env);
          if (Object.keys(edit).length > 0) {
            yield* session.note(`Updating sandbox ${desired.name}...`);
            yield* Agent37.editInstance({ id: sandboxId, ...edit });
          }

          let envApplied = !envChanged;
          let disturbed = false;

          const onBuiltTemplate = built !== undefined && instance.template === built.template.name;
          const staleRevision =
            onBuiltTemplate && instance.template_revision !== built.template.revision;
          if (instance.template !== desired.template || staleRevision) {
            yield* session.note(`Moving sandbox ${desired.name} to ${desired.template}...`);
            yield* Agent37.updateInstance(
              onBuiltTemplate ? { id: sandboxId } : { id: sandboxId, template: desired.template },
            );
            yield* settle(sandboxId, LIFECYCLE_BUDGET);
            envApplied = true;
            disturbed = true;
          }

          const resize = resizeFields(desired, instance);
          if (Object.keys(resize).length > 0) {
            yield* session.note(`Resizing sandbox ${desired.name}...`);
            yield* ensureAwake(sandboxId);
            yield* Agent37.resizeInstance({ id: sandboxId, ...resize });
            yield* settle(sandboxId, LIFECYCLE_BUDGET);
            envApplied = true;
            disturbed = true;
          }

          if (!envApplied && prior !== "stopped") {
            yield* session.note(`Restarting sandbox ${desired.name} to apply its environment...`);
            yield* ensureAwake(sandboxId);
            yield* Agent37.restartInstance({ id: sandboxId });
            yield* settle(sandboxId, LIFECYCLE_BUDGET);
            disturbed = true;
          }

          const abandoned = output?.program?.template;
          if (abandoned !== undefined && abandoned !== built?.template.name) {
            yield* deleteOwnedTemplate(abandoned);
          }

          const budget = yield* Agent37.getInstanceBudget({ id: sandboxId });
          const finalBudget =
            budget.monthly_cap_micros === desired.monthlyBudget
              ? budget
              : yield* Agent37.setInstanceBudget({
                  id: sandboxId,
                  monthly_cap_micros: desired.monthlyBudget,
                });

          const publicPort =
            built !== undefined || output?.program !== undefined
              ? yield* syncPublicPort(
                  sandboxId,
                  built !== undefined && news.public === true ? port : undefined,
                )
              : undefined;

          instance = yield* settle(sandboxId);
          const url =
            publicPort === undefined
              ? portUrl(instance, port)
              : Redacted.isRedacted(publicPort.url)
                ? Redacted.value(publicPort.url)
                : publicPort.url;
          if (
            built !== undefined &&
            instance.status === "running" &&
            (prior === "running" || disturbed)
          ) {
            yield* session.note(`Waiting for the program in sandbox ${desired.name}...`);
            yield* awaitProgram({
              sandboxId,
              port,
              url,
              authenticated: publicPort === undefined,
            });
          }
          if (disturbed) {
            instance = yield* restoreState(sandboxId, prior);
          }

          const envState = { envHash: desired.envHash, envKeys: desired.envKeys };
          if (built === undefined) return toAttributes(instance, finalBudget, envState);
          return toAttributes(instance, finalBudget, envState, {
            url,
            program: {
              template: built.template.name,
              templateRevision: built.template.revision ?? undefined,
              hash: built.hash,
              port,
              command: built.command,
              public: publicPort !== undefined,
            },
          });
        }),

        delete: Effect.fn(function* ({ output }) {
          const live = yield* observeById(output.sandboxId);
          const templates = new Set(
            [output.program?.template, programTemplateOf(live)].filter(
              (name): name is string => name !== undefined,
            ),
          );
          yield* deleteInstance(output.sandboxId);
          for (const name of templates) {
            yield* deleteOwnedTemplate(name);
          }
        }),
      };
    }),
  );
