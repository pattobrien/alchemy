import type * as limrun from "@distilled.cloud/limrun/limrun";
import type * as macos from "@distilled.cloud/limrun/macos";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type {
  SandboxTerminated,
  SandboxWaitTimedOut,
  SnapshotPermissionsMissing,
  SnapshotRestoreFailed,
} from "./Errors.ts";
import type { SandboxRole, SandboxSnapshot } from "./Sandbox.ts";
import type { LimrunError, LimrunSandbox } from "./SandboxClient.ts";

/** Options for a macOS sandbox created at run time. */
export interface CreateSandboxOptions {
  /** Your labels, merged under the host's `alchemy.*` labels. */
  readonly labels?: Readonly<Record<string, string>>;
  /** A human-readable name shown in the Limrun console. */
  readonly displayName?: string;
  /**
   * The folder-style name Limrun files the sandbox under.
   * @default `users/<user>/<id>`
   */
  readonly name?: string;
  /**
   * The asset permissions the sandbox's token carries.
   * @default the organization's default role
   */
  readonly role?: SandboxRole;
  /**
   * A disk snapshot the sandbox restores once it is ready, before `create`
   * returns, and saves to `key` when it ends. A key with no snapshot yet
   * starts from a clean disk. A `role` you set must grant
   * `asset:name/<key>:read`, `:create`, `:upload` and `:update` (and `read`
   * on each of `restoreKeys`), or `create` fails with
   * `Limrun.SnapshotPermissionsMissing` before anything is created. A failed
   * restore fails with `Limrun.SnapshotRestoreFailed` and deletes the sandbox.
   */
  readonly snapshot?: SandboxSnapshot;
  /** The virtual machine's size, named for its vCPUs and GiB of memory. @default "4c15g" */
  readonly size?: limrun.MacOSInstanceSize;
  /** The jurisdiction Limrun places the sandbox in. */
  readonly jurisdiction?: "us" | "eu" | "as";
  /**
   * How long the sandbox may go without commands, file calls or input
   * before Limrun ends it.
   * @default the organization's default
   */
  readonly inactivityTimeout?: Duration.Input;
  /** How long the sandbox may run in total before Limrun ends it. */
  readonly hardTimeout?: Duration.Input;
}

/** Limrun's `listMacosInstances` filters, with `labels` as a record. */
export interface ListSandboxesOptions {
  /** Only sandboxes with all of these labels. */
  readonly labels?: Readonly<Record<string, string>>;
  /** Only sandboxes in this state, e.g. `ready`. */
  readonly state?: limrun.MacOSInstanceState;
}

/** Limrun macOS sandboxes: create, connect to, list and delete them. */
export interface SandboxesClient {
  /** Creates a macOS sandbox and waits until it is ready. */
  create(
    options?: CreateSandboxOptions,
  ): Effect.Effect<
    LimrunSandbox,
    | LimrunError
    | SandboxTerminated
    | SandboxWaitTimedOut
    | SnapshotPermissionsMissing
    | SnapshotRestoreFailed
    | macos.InvalidSnapshotRequest
    | macos.SnapshotKeyConflict
    | Schema.SchemaError,
    RuntimeContext
  >;
  /** A handle to an existing sandbox. */
  connect(sandboxId: string): Effect.Effect<LimrunSandbox, LimrunError, RuntimeContext>;
  /** A sandbox's details. */
  get(sandboxId: string): Effect.Effect<limrun.MacOSInstance, LimrunError, RuntimeContext>;
  /** Sandboxes, filtered by labels or state. */
  list(
    options?: ListSandboxesOptions,
  ): Effect.Effect<ReadonlyArray<limrun.MacOSInstance>, LimrunError, RuntimeContext>;
  /** Ends a sandbox. */
  delete(sandboxId: string): Effect.Effect<void, LimrunError, RuntimeContext>;
  /**
   * Waits until a sandbox you ended has saved its snapshot, and returns the
   * save. Limrun can report an ended sandbox as running for a moment, so
   * one it still reports running is polled until it reports ended, for up
   * to 30 seconds, then fails with `Limrun.SandboxWaitTimedOut`. Returns
   * `undefined` when the sandbox saved nothing or Limrun no longer has it.
   */
  waitUntilSaved(
    sandboxId: string,
  ): Effect.Effect<
    limrun.MacOSSnapshotStatusSave | undefined,
    LimrunError | SandboxWaitTimedOut,
    RuntimeContext
  >;
  /**
   * Deletes the snapshot saved under `key`, so the next sandbox that
   * restores from it starts from a clean disk. Does nothing when there is
   * none. Wait for sandboxes that save to `key` to finish first, or their
   * save brings it back.
   */
  deleteSnapshot(key: string): Effect.Effect<void, LimrunError, RuntimeContext>;
}

/**
 * Create and manage Limrun macOS sandboxes from a Worker, Function or any
 * other host, and run commands, processes and file operations in them.
 *
 * Sandboxes created at run time are labelled with the stack, stage and
 * host (`alchemy.stack`, `alchemy.stage`, `alchemy.id`) and are not deleted
 * when the stack is destroyed; Limrun ends them after their
 * `inactivityTimeout` or `hardTimeout`. List them by those labels to clean
 * them up early. Labels you pass to `create` merge underneath; they never
 * replace the `alchemy.*` ones.
 *
 * Limrun has no API to mint or scope an API key. It has workload identity
 * federation, and the SDK ships the token exchange, but the trust can only
 * be created in Limrun's console and these bindings do not use it yet. So
 * the host gets the deployer's own organization-wide API key, bound as a
 * secret. It can do anything the
 * deployer's key can.
 *
 * Limrun's guest API has no stdin: `exec` uploads `stdin` to a file in
 * `/tmp`, redirects the command from it and removes it afterwards, and a
 * started process's `write` fails with
 * `Limrun.ProcessStdinUnsupported`.
 *
 * ### Creating sandboxes
 * **Example:** One sandbox per request, ended when the request ends
 * ```typescript
 * const sandboxes = yield* Limrun.CreateSandbox();
 * // in fetch:
 * const sandbox = yield* Effect.acquireRelease(
 *   sandboxes.create({ inactivityTimeout: "3 minutes" }),
 *   (sandbox) => Effect.ignore(sandbox.delete()),
 * );
 * const result = yield* sandbox.exec("sw_vers -productVersion");
 * ```
 *
 * **Example:** A sandbox per task, found by label
 * ```typescript
 * const [existing] = yield* sandboxes.list({ labels: { task }, state: "ready" });
 * const sandbox = existing
 *   ? yield* sandboxes.connect(existing.metadata.id)
 *   : yield* sandboxes.create({ labels: { task } });
 * ```
 *
 * **Example:** A sandbox per task that resumes its disk from a snapshot
 * ```typescript
 * const key = `tasks/${task}`;
 * const sandbox = yield* sandboxes.create({
 *   name: `tasks/${task}`,
 *   role: {
 *     permissions: ["read", "create", "upload", "update"].map(
 *       (verb) => `asset:name/${key}:${verb}`,
 *     ),
 *   },
 *   snapshot: { key, excludePaths: ["~/Library/Caches"] },
 * });
 * ```
 *
 * ### Running commands
 * `exec` runs to completion and returns `{ exitCode, stdout, stderr }`; a
 * non-zero exit is returned, not failed. A string runs in zsh, an array
 * runs its arguments quoted.
 *
 * **Example:** A shell line, an argument vector, env, cwd and a timeout
 * ```typescript
 * const build = yield* sandbox.exec("xcodebuild -version", { cwd: "/Users/limrun" });
 * const version = yield* sandbox.exec(["node", "--version"]);
 * const greeted = yield* sandbox.exec("echo $GREETING", { env: { GREETING: "hi" } });
 * const slow = yield* sandbox.exec("sleep 60", { timeout: "5 seconds" }); // exitCode 124
 * ```
 *
 * **Example:** Start a process in the background and stream its output
 * ```typescript
 * const server = yield* sandbox.start("python3 -m http.server 8000");
 * yield* server.output.pipe(
 *   Stream.take(1),
 *   Stream.runForEach((chunk) => Effect.log(new TextDecoder().decode(chunk.data))),
 * );
 * yield* server.kill();
 * ```
 *
 * ### Files
 * **Example:** Write, read, list and remove
 * ```typescript
 * yield* sandbox.files.makeDir("/tmp/work");
 * yield* sandbox.files.write("/tmp/work/a.txt", "hello");
 * const text = yield* sandbox.files.readText("/tmp/work/a.txt");
 * const entries = yield* sandbox.files.list("/tmp/work");
 * yield* sandbox.files.remove("/tmp/work/a.txt");
 * ```
 *
 * ### Connecting to a port
 * **Example:** A raw TCP exchange with a server in the sandbox
 * ```typescript
 * const port = yield* sandbox.getTcpPort(8000);
 * const reply = yield* Effect.scoped(
 *   Effect.flatMap(port.connect, (connection) =>
 *     connection.exchange("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"),
 *   ),
 * );
 * ```
 *
 * @binding
 * @product Sandbox
 */
export interface CreateSandbox extends Binding.Service<
  CreateSandbox,
  "Limrun.CreateSandbox",
  () => Effect.Effect<SandboxesClient>
> {}

export const CreateSandbox = Binding.Service<CreateSandbox>("Limrun.CreateSandbox");
