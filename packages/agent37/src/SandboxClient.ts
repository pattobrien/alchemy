import type * as sandbox from "@distilled.cloud/agent37/sandbox";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Sandbox from "alchemy/Sandbox";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { NotSettled } from "./internal/Settle.ts";

/** A command ran past its `timeout` and was killed. */
export class ExecTimedOut extends Data.TaggedError("Agent37.ExecTimedOut")<{
  readonly timeoutSeconds: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  override get message() {
    return `The command ran past its ${this.timeoutSeconds}s timeout and was killed.`;
  }
}

/** A file or directory the sandbox doesn't have. */
export class SandboxFileNotFound extends Data.TaggedError("Agent37.SandboxFileNotFound")<{
  readonly path: string;
}> {
  override get message() {
    return `No such file or directory in the sandbox: ${this.path}`;
  }
}

/** A file operation the sandbox refused: a directory where a file was expected, a permission. */
export class SandboxFileError extends Data.TaggedError("Agent37.SandboxFileError")<{
  readonly path: string;
  readonly reason: string;
}> {
  override get message() {
    return `${this.path}: ${this.reason}`;
  }
}

/** Agent37 answered an exec without an exit code, which only a background command does. */
export class ExecNoExitCode extends Data.TaggedError("Agent37.ExecNoExitCode")<{
  readonly sandboxId: string;
}> {
  override get message() {
    return "Agent37 answered the command without an exit code.";
  }
}

/** Agent37 answered a background exec without a process id. */
export class ExecNoProcessId extends Data.TaggedError("Agent37.ExecNoProcessId")<{
  readonly sandboxId: string;
}> {
  override get message() {
    return "Agent37 started the command in the background without returning its process id.";
  }
}

/** An environment variable name a shell cannot set: it must match `[A-Za-z_][A-Za-z0-9_]*`. */
export class InvalidEnvName extends Data.TaggedError("Agent37.InvalidEnvName")<{
  readonly envName: string;
}> {
  override get message() {
    return `Not a valid environment variable name: ${JSON.stringify(this.envName)}`;
  }
}

/**
 * A lifecycle call left the sandbox `failed`, or a sandbox just created or
 * forked did not reach `running`; that sandbox is deleted, and `sandboxId`
 * names it.
 */
export class SandboxLifecycleFailed extends Data.TaggedError("Agent37.SandboxLifecycleFailed")<{
  readonly sandboxId: string;
  readonly code: string;
  readonly reason: string;
}> {
  override get message() {
    return `The sandbox ${this.sandboxId} failed (${this.code}): ${this.reason}`;
  }
}

/** A sandbox `CreateSandbox` did not create, asked for by id. */
export class SandboxNotOwned extends Data.TaggedError("Agent37.SandboxNotOwned")<{
  readonly sandboxId: string;
}> {
  override get message() {
    return `The sandbox ${this.sandboxId} was not created by this binding's host.`;
  }
}

/**
 * A background command that ended without recording how: the sandbox
 * restarted under it, or its state under `/tmp` was removed.
 */
export class SandboxProcessLost extends Data.TaggedError("Agent37.SandboxProcessLost")<{
  readonly sandboxId: string;
  readonly processId: number;
}> {
  override get message() {
    return `The process ${this.processId} in the sandbox ${this.sandboxId} ended without recording its exit code.`;
  }
}

/** No background command started with `start` has this process id, or it has been cleaned up. */
export class SandboxProcessNotFound extends Data.TaggedError("Agent37.SandboxProcessNotFound")<{
  readonly sandboxId: string;
  readonly processId: number;
}> {
  override get message() {
    return `No background command ${this.processId} in the sandbox ${this.sandboxId}.`;
  }
}

/** Errors a sandbox call can fail with. */
export type Agent37Error =
  | sandbox.Agent37OpError
  | ExecTimedOut
  | ExecNoExitCode
  | ExecNoProcessId
  | InvalidEnvName
  | SandboxFileNotFound
  | SandboxFileError
  | SandboxNotOwned
  | SandboxLifecycleFailed
  | SandboxProcessLost
  | SandboxProcessNotFound
  | NotSettled;

/** A command: a shell line (run with `sh -c`) or an argument vector (no shell). */
export type Command = Sandbox.Command;

/**
 * `cwd` defaults to the image user's home folder (`/home/node` on system
 * templates). `timeout` sends the command `SIGTERM`, then `SIGKILL` 5
 * seconds later, and fails with `Agent37.ExecTimedOut`; a command that exits
 * 124 or 137 by itself under a `timeout` reads as timed out too. `stdin` of
 * any size is written to the command's stdin. `env` names must match
 * `[A-Za-z_][A-Za-z0-9_]*`, or the call fails with `Agent37.InvalidEnvName`.
 */
export type ExecOptions = Sandbox.ExecOptions;

/** What a finished command printed, and its exit code. A non-zero exit code is returned, not failed. */
export interface ExecResult extends Sandbox.ExecResult {
  /** Whether either stream spilled past Agent37's 512 KB cap and lost its middle. */
  readonly truncated: boolean;
}

/** `cwd` defaults to the image user's home folder. */
export interface StartOptions {
  /** Working directory. */
  readonly cwd?: string;
  /** Extra environment variables. */
  readonly env?: Readonly<Record<string, string>>;
}

/** A piece of a background command's output. */
export type ProcessOutput = Sandbox.ProcessOutput;

/**
 * A command running in the background. It keeps running after the request
 * that started it ends; `processes.attach(processId)` picks it up again.
 * Agent37 has no stdin for background commands. Once `output` has read the
 * last of an ended command's output, the command's state is removed:
 * `wait` on the same `Process` still answers, but `attach` no longer finds it.
 * A command that outlives a restart of the sandbox fails `output` and `wait`
 * with `Agent37.SandboxProcessLost`.
 */
export interface Process {
  /** The process id, as a string. */
  readonly id: string;
  /** The process id in the sandbox, which leads the command's process group. */
  readonly processId: number;
  /** stdout and stderr from where it was started or attached, until it exits. */
  readonly output: Stream.Stream<ProcessOutput, Agent37Error, RuntimeContext>;
  /**
   * Signals the command's process group and waits until it is gone, up to 5
   * seconds before it sends `SIGKILL`. Killing an ended command succeeds.
   */
  kill(signal?: "SIGTERM" | "SIGKILL"): Effect.Effect<void, Agent37Error, RuntimeContext>;
  /** Waits for it to exit. A killed command exits with 128 plus the signal. */
  readonly wait: Effect.Effect<{ readonly exitCode: number }, Agent37Error, RuntimeContext>;
}

/** Background commands in the sandbox. */
export interface Processes {
  /**
   * Picks up a background command by its process id; its output continues
   * from now. Fails with `Agent37.SandboxProcessNotFound` for an id `start`
   * did not return or one already cleaned up.
   */
  attach(processId: number): Effect.Effect<Process, Agent37Error, RuntimeContext>;
}

/** A file or directory in the sandbox. `size` is set on files. */
export type EntryInfo = Sandbox.FileEntry;

/**
 * The sandbox's filesystem, as the image's default user. Relative paths
 * resolve in that user's home folder. Files of any size go through `exec`
 * in pieces that keep every request under Agent37's 1 MB cap. A missing path
 * fails with `Agent37.SandboxFileNotFound`.
 */
export type Files = Sandbox.Files<Agent37Error, EntryInfo>;

/**
 * A port inside the sandbox, at `https://{sandboxId}-{port}.agent37.app`, or
 * the template's default port at `https://{sandboxId}.agent37.app`. `fetch`
 * sends the workspace key as `X-Agent37-Key`; Agent37's edge strips it
 * before the request reaches the sandbox.
 */
export interface Port extends Sandbox.SandboxPort<Agent37Error> {
  /** The port's URL. */
  readonly url: string;
}

/** Options for {@link SandboxOperations.logs}. */
export type LogsOptions = Omit<sandbox.GetInstanceLogsRequest, "id">;
/** Options for {@link SandboxOperations.metrics}. */
export type MetricsOptions = Omit<sandbox.GetInstanceMetricsRequest, "id">;
/** Options for {@link SandboxOperations.events}. */
export type EventsOptions = Omit<sandbox.ListInstanceEventsRequest, "id">;
/** Options for {@link SandboxOperations.signedUrl}. */
export type SignedUrlOptions = Omit<sandbox.CreateInstanceSignedUrlRequest, "id" | "port">;
/** Options for {@link SandboxOperations.snapshot}. */
export type SnapshotOptions = Omit<sandbox.SnapshotInstanceRequest, "id" | "name">;

/**
 * What you can do with a sandbox, however you got it. A sleeping sandbox
 * wakes for `exec`; a stopped one fails it with `InvalidRequest` until you
 * `resume()` it.
 */
export interface SandboxOperations
  extends
    Sandbox.SandboxExec<Agent37Error, ExecResult, ExecOptions>,
    Sandbox.SandboxFiles<Agent37Error, EntryInfo>,
    Sandbox.SandboxPorts<Agent37Error, Port> {
  /** Runs a command to completion. */
  exec(
    command: Command,
    options?: ExecOptions,
  ): Effect.Effect<ExecResult, Agent37Error, RuntimeContext>;
  /**
   * Starts a command in the background, its output kept in files under
   * `/tmp/.alchemy-agent37`. Agent37's exec has no stream, so `output` polls
   * those files from where it last read: again at once while there is more,
   * and every 500 ms while the command is quiet.
   */
  start(
    command: Command,
    options?: StartOptions,
  ): Effect.Effect<Process, Agent37Error, RuntimeContext>;
  readonly processes: Processes;
  readonly files: Files;
  /** A port inside the sandbox; without a port, the template's default port. */
  getTcpPort(port?: number): Effect.Effect<Port, Agent37Error, RuntimeContext>;
  /** Live details: state, shape, template, metadata. */
  describe(): Effect.Effect<sandbox.Instance, Agent37Error, RuntimeContext>;
  /** Resumes a stopped or sleeping sandbox and waits until it runs. */
  resume(): Effect.Effect<void, Agent37Error, RuntimeContext>;
  /** Stops the sandbox, keeping its disk, and waits until it is stopped. */
  stop(): Effect.Effect<void, Agent37Error, RuntimeContext>;
  /**
   * Checkpoints the sandbox to `sleeping`, where it bills its disk alone,
   * and waits until it sleeps. Any request to its URLs or an `exec` wakes it.
   */
  sleep(): Effect.Effect<void, Agent37Error, RuntimeContext>;
  /** Restarts the sandbox's container and waits until it runs again. */
  restart(): Effect.Effect<void, Agent37Error, RuntimeContext>;
  /** Saves the sandbox's disk as the next revision of the workspace template `name`. */
  snapshot(
    name: string,
    options?: SnapshotOptions,
  ): Effect.Effect<sandbox.Template, Agent37Error, RuntimeContext>;
  /** The container's most recent log lines and a health readout. */
  logs(
    options?: LogsOptions,
  ): Effect.Effect<sandbox.GetInstanceLogsResponse, Agent37Error, RuntimeContext>;
  /** CPU, memory and disk series over the last `hours`. */
  metrics(
    options?: MetricsOptions,
  ): Effect.Effect<sandbox.GetInstanceMetricsResponse, Agent37Error, RuntimeContext>;
  /** When the sandbox started, slept, woke and stopped, by UTC day. */
  events(
    options?: EventsOptions,
  ): Effect.Effect<sandbox.ListInstanceEventsResponse, Agent37Error, RuntimeContext>;
  /** A time-boxed link a browser can open to one port, with no key. */
  signedUrl(
    port: number,
    options?: SignedUrlOptions,
  ): Effect.Effect<sandbox.CreateInstanceSignedUrlResponse, Agent37Error, RuntimeContext>;
  /** Takes the sandbox's one manual backup, replacing the previous one. */
  backup(): Effect.Effect<sandbox.InstanceBackup, Agent37Error, RuntimeContext>;
  /** The sandbox's restore points, newest first. */
  backups(): Effect.Effect<ReadonlyArray<sandbox.InstanceBackup>, Agent37Error, RuntimeContext>;
  /**
   * Restores the sandbox's disk from a backup. The sandbox is `updating`
   * until the restore finishes, which can take minutes; `describe()` it to
   * follow.
   */
  restore(backupId: string): Effect.Effect<sandbox.InstanceAck, Agent37Error, RuntimeContext>;
}

/** Options for {@link Agent37Sandbox.fork}. */
export type ForkOptions = Omit<sandbox.ForkInstanceRequest, "id" | "metadata"> & {
  /** Your key/value pairs, under the host's `alchemy::` ownership keys. */
  readonly metadata?: Readonly<Record<string, string>>;
};

/**
 * A sandbox created or connected at runtime (`CreateSandbox`). Holds only
 * its id, so `connect(id)` rebuilds it in any request.
 */
export interface Agent37Sandbox extends SandboxOperations {
  readonly sandboxId: string;
  /** What Agent37 returned for the sandbox when it was created or connected. */
  readonly info: sandbox.Instance;
  /** An independent copy of the sandbox's disk, owned by the same host. */
  fork(options?: ForkOptions): Effect.Effect<Agent37Sandbox, Agent37Error, RuntimeContext>;
  /** Deletes the sandbox with its disk. Deleting one that is gone succeeds. */
  delete(): Effect.Effect<void, Agent37Error, RuntimeContext>;
}

/**
 * A sandbox declared in the stack (`ConnectSandbox`). The same operations
 * as {@link Agent37Sandbox} except `fork` and `delete`: the stack owns it.
 * Its id is read at runtime.
 */
export interface ConnectedSandbox extends SandboxOperations {
  readonly sandboxId: Effect.Effect<string, never, RuntimeContext>;
}
