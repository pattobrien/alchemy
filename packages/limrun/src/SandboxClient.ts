import type { ConfigError } from "@distilled.cloud/core/errors";
import type * as Limrun from "@distilled.cloud/limrun";
import type * as limrun from "@distilled.cloud/limrun/limrun";
import type * as macos from "@distilled.cloud/limrun/macos";
import type * as PortForward from "@distilled.cloud/limrun/PortForward";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Sandbox from "alchemy/Sandbox";
import type * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type {
  GuestCommandFailed,
  PortFetchUnavailable,
  ProcessStdinUnsupported,
} from "./Errors.ts";

/** Errors a Limrun sandbox call can fail with. */
export type LimrunError =
  | Limrun.LimrunOpError
  | Limrun.GuestOpError
  | limrun.InstanceNotFound
  | limrun.InvalidInstanceId
  | limrun.InvalidLabelSelector
  | macos.ExecNotFound
  | macos.FileNotFound
  | macos.IsADirectory
  | macos.InvalidExecRequest
  | Limrun.ExecStreamClosed
  | Limrun.LimrunParseError
  | Limrun.TokenRequestFailed
  | ConfigError
  | PortForward.PortForwardOpenError
  | PortForward.GuestConnectionReadError
  | PortForward.GuestConnectionWriteError
  | GuestCommandFailed
  | PortFetchUnavailable
  | ProcessStdinUnsupported;

/** A command: a shell line (run by zsh) or an argument vector. */
export type Command = Sandbox.Command;

/**
 * `cwd` is absolute or relative to the home folder (`/Users/limrun`); a
 * missing folder exits with 127. `timeout` stops the command, which then
 * exits with 124.
 */
export type ExecOptions = Sandbox.ExecOptions;

/**
 * What a finished command printed, and its exit code. A non-zero exit code
 * is returned, not failed. `exitCode` is -1 when no exit event arrives, the
 * same value a cancelled process reports. Output is collected line by line,
 * so each line ends with a newline and binary output is not preserved.
 */
export interface ExecResult extends Sandbox.ExecResult {
  /** Limrun's id for the execution. */
  readonly execId: string;
}

export interface StartOptions {
  /** Working directory, absolute or relative to `/Users/limrun`. */
  readonly cwd?: string;
  /** Environment variables for the command. */
  readonly env?: Readonly<Record<string, string>>;
  /** Stops the command after this long; it then exits with 124. @default 1 hour */
  readonly timeout?: Duration.Input;
}

/** A line of a process's output, with its newline. */
export type ProcessOutput = Sandbox.ProcessOutput;

/**
 * A command running in the background. It keeps running after the request
 * that started it ends; `processes.attach(id)` picks it up again.
 *
 * Limrun's guest API has no stdin, so `write` fails with
 * `Limrun.ProcessStdinUnsupported`. `kill` cancels the execution, whatever
 * the signal; it then exits with -1.
 */
export interface Process extends Sandbox.Process<LimrunError> {
  /** Limrun's execution id. */
  readonly id: string;
  /** stdout and stderr from the start of the execution, until it exits. */
  readonly output: Sandbox.Process<LimrunError>["output"];
  /** Waits for it to exit, with everything it printed. */
  readonly wait: Effect.Effect<ExecResult, LimrunError, RuntimeContext>;
}

/** Background commands in the sandbox. */
export interface Processes {
  /** Picks up a background command by its execution id. */
  attach(id: string): Effect.Effect<Process, LimrunError, RuntimeContext>;
}

/** A file or directory in the sandbox. */
export type EntryInfo = Sandbox.FileEntry;

/**
 * The sandbox's filesystem. Paths are absolute, `~/`-prefixed, or relative
 * to the home folder (`/Users/limrun`). A missing path fails with
 * `FileNotFound`.
 *
 * `stat` lists the parent folder, so it reports files and directories,
 * never symlinks. `makeDir` runs `mkdir -p` in the guest, and fails with
 * `Limrun.GuestCommandFailed` when it exits non-zero.
 */
export interface Files extends Sandbox.Files<LimrunError, EntryInfo> {}

/**
 * A TCP port inside a Limrun sandbox, reached through Limrun's port
 * forward; the sandbox has no public address. `connect` opens a raw TCP
 * connection. `fetch` fails with `Limrun.PortFetchUnavailable`: HTTP over
 * the port forward is not implemented yet.
 */
export interface Port extends Sandbox.SandboxPort<LimrunError> {
  readonly port: number;
  /** Opens a TCP connection to the port, closed with the ambient scope. */
  readonly connect: Effect.Effect<
    PortForward.GuestConnection,
    LimrunError,
    RuntimeContext | Scope.Scope
  >;
}

/**
 * What you can do with a sandbox, however you got it. Calls into a sandbox
 * Limrun has ended fail with `InstanceNotRunning` or `ConfigError`.
 * Commands and file calls reset its inactivity timer. There is no `pty`:
 * Limrun's guest API has no terminal operation.
 */
export interface SandboxOperations
  extends
    Sandbox.SandboxExec<LimrunError, ExecResult, ExecOptions>,
    Sandbox.SandboxFiles<LimrunError, EntryInfo>,
    Sandbox.SandboxPorts<LimrunError, Port> {
  /** Runs a command to completion. */
  exec(
    command: Command,
    options?: ExecOptions,
  ): Effect.Effect<ExecResult, LimrunError, RuntimeContext>;
  /** Starts a command in the background. */
  start(
    command: Command,
    options?: StartOptions,
  ): Effect.Effect<Process, LimrunError, RuntimeContext>;
  readonly processes: Processes;
  readonly files: Files;
  getTcpPort(port: number): Effect.Effect<Port, LimrunError, RuntimeContext>;
  /** Live details: state, labels, endpoints. */
  describe(): Effect.Effect<limrun.GetMacosInstanceResponse, LimrunError, RuntimeContext>;
}

/**
 * A sandbox created or connected at runtime (`CreateSandbox`). Holds only
 * its id, so it can be rebuilt with `connect(id)` in any request.
 */
export interface LimrunSandbox extends SandboxOperations {
  readonly sandboxId: string;
  /** What Limrun returned for the sandbox when it was created or connected. */
  readonly info: limrun.MacOSInstance;
  /** Ends the sandbox. Limrun can't stop and resume one. */
  delete(): Effect.Effect<void, LimrunError, RuntimeContext>;
}

/**
 * A sandbox declared in the stack (`ConnectSandbox`). The same operations
 * as {@link LimrunSandbox} except `delete`; its id is read at runtime.
 */
export interface ConnectedSandbox extends SandboxOperations {
  readonly sandboxId: Effect.Effect<string, never, RuntimeContext>;
}
