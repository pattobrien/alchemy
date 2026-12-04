import type { CreateIngressError } from "@distilled.cloud/namespacelabs/unstable/compute";
import type {
  RunCommandError,
  RunCommandSyncError,
} from "@distilled.cloud/namespacelabs/unstable/compute_command";
import type * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Sandbox from "alchemy/Sandbox";
import type { SandboxError } from "alchemy/SandboxAgentClient";
import * as Data from "effect/Data";
import type * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import type { DevboxNotReturned } from "./Devbox.ts";

/** The devbox has no running instance: `activate()` it first. */
export class DevboxNotRunning extends Data.TaggedError("NamespaceLabs.DevboxNotRunning")<{
  readonly devbox: string;
}> {
  override get message() {
    return `Devbox ${this.devbox} is not running; activate it first`;
  }
}

/** Namespace registered an ingress for the port but returned no hostname for it. */
export class DevboxIngressMissing extends Data.TaggedError("NamespaceLabs.DevboxIngressMissing")<{
  readonly devbox: string;
  readonly instanceId: string;
  readonly port: number;
}> {
  override get message() {
    return `Namespace returned no ingress for port ${this.port} of devbox ${this.devbox} (instance ${this.instanceId})`;
  }
}

/** The devbox runs an OS a devbox handle cannot drive. */
export class DevboxShapeUnsupported extends Data.TaggedError(
  "NamespaceLabs.DevboxShapeUnsupported",
)<{
  readonly devbox: string;
  readonly os: string;
  readonly arch: string;
}> {
  override get message() {
    return `Devbox ${this.devbox} runs ${this.os}/${this.arch}; a devbox handle drives linux and macos devboxes`;
  }
}

/** The devbox exists but this binding did not create it. */
export class DevboxNotOwned extends Data.TaggedError("NamespaceLabs.DevboxNotOwned")<{
  readonly devbox: string;
}> {
  override get message() {
    return `Devbox ${this.devbox} was not created by this binding`;
  }
}

/** Labels starting with `alchemy.` or `alchemy::` belong to Alchemy. */
export class DevboxLabelReserved extends Data.TaggedError("NamespaceLabs.DevboxLabelReserved")<{
  readonly keys: ReadonlyArray<string>;
}> {
  override get message() {
    return `Labels ${this.keys.join(", ")} start with alchemy. or alchemy::, which Alchemy reserves`;
  }
}

/** The devbox did not become ready within `startTimeout`. It was expired. */
export class DevboxStartTimedOut extends Data.TaggedError("NamespaceLabs.DevboxStartTimedOut")<{
  readonly devbox: string;
  readonly timeout: string;
}> {
  override get message() {
    return `Devbox ${this.devbox} was not ready within ${this.timeout}; the binding asked Namespace to expire it`;
  }
}

/** Every error a call through a devbox handle can fail with. */
export type DevboxHandleError =
  | SandboxError
  | privateDevbox.FetchError
  | CreateIngressError
  | RunCommandSyncError
  | RunCommandError
  | DevboxNotRunning
  | DevboxIngressMissing
  | DevboxShapeUnsupported;

/** A port inside a devbox, reached through its Namespace ingress. */
export interface DevboxPort extends Sandbox.SandboxPort<DevboxHandleError> {
  readonly port: number;
  /** `https://<ingress hostname>`. Requests need an ingress access token. */
  readonly url: string;
}

/** A volume snapshot of a devbox. */
export interface DevboxSnapshotInfo {
  readonly id: string;
  readonly createdAt: string | undefined;
  /** Empty until the snapshot is complete. */
  readonly completedSnapshotId: string;
  readonly usedBytes: number;
}

/** A devbox this binding created, as `list` reports it. */
export interface DevboxSummary {
  readonly devboxId: string;
  readonly name: string;
  readonly os: string | undefined;
  readonly labels: Record<string, string>;
  readonly createdAt: string | undefined;
}

/**
 * A devbox driven through Namespace's `CommandService.RunCommand`:
 * commands, processes, files, terminals and ports, and its lifecycle.
 * Commands run as the devbox user in their environment: `devbox` in
 * `/workspaces` on Linux, and the logged-in user in the GUI session in
 * `/Volumes/devbox/workspace` on macOS.
 */
export interface DevboxHandle
  extends
    Sandbox.SandboxExec<DevboxHandleError>,
    Sandbox.SandboxProcesses<DevboxHandleError>,
    Sandbox.SandboxFiles<DevboxHandleError>,
    Sandbox.SandboxPty<DevboxHandleError>,
    Sandbox.SandboxPorts<DevboxHandleError, DevboxPort> {
  /** Re-attaches to a process started earlier, by its id. */
  attach(id: string): Sandbox.Process<DevboxHandleError>;
  /** Succeeds once the devbox runs a command for this host. */
  ping(): Effect.Effect<void, DevboxHandleError, RuntimeContext>;
  /** `running` while the devbox has an instance. */
  state(): Effect.Effect<"running" | "stopped", privateDevbox.FetchError, RuntimeContext>;
  /** Snapshots the volume and stops the instance. */
  stop(): Effect.Effect<void, privateDevbox.StopError, RuntimeContext>;
  /** Starts an instance and waits until it runs a command. Activating a running devbox succeeds. */
  activate(): Effect.Effect<void, privateDevbox.ActivateError | DevboxHandleError, RuntimeContext>;
  /** Volume snapshots, newest first. */
  listSnapshots(): Effect.Effect<
    ReadonlyArray<DevboxSnapshotInfo>,
    privateDevbox.ListSnapshotsError,
    RuntimeContext
  >;
}

/** What `create` and `fork` take. */
export interface CreateDevboxInput {
  /** Unique per user: letters, digits and `-`, at most 63. */
  readonly name: string;
  /** Labels on the devbox, next to the binding's own `alchemy.*` labels. */
  readonly labels?: Record<string, string>;
  /**
   * Namespace's `busyEnsureMinimumDuration`, set before the first
   * activation of a devbox `create` makes. The first window after
   * activation is at least 15 minutes on Linux and about 30 on macOS, and a
   * value at or under 900 s changes nothing on Linux. On `fork` the value is
   * set after the fork exists, which is not measured.
   */
  readonly idleTimeout?: Duration.Input;
  /** How long to wait for the devbox to be ready before expiring it. */
  readonly startTimeout?: Duration.Input;
}

/** A devbox made by {@link CreateDevbox}. */
export interface NamespaceDevbox extends DevboxHandle {
  readonly devboxId: string;
  readonly name: string;
  /** Deletes the devbox and its volume. Expiring a missing devbox succeeds. */
  expire(): Effect.Effect<void, privateDevbox.ExpireError, RuntimeContext>;
  /**
   * A new devbox from this one's last stop snapshot, made and owned by the
   * same binding. Namespace forks only Linux devboxes that were stopped once.
   */
  fork(
    input: CreateDevboxInput,
  ): Effect.Effect<
    NamespaceDevbox,
    | privateDevbox.CreateFromDevboxError
    | privateDevbox.UpdateError
    | privateDevbox.ActivateError
    | DevboxNotReturned
    | DevboxLabelReserved
    | DevboxStartTimedOut,
    RuntimeContext
  >;
}

/** The one devbox a {@link ConnectDevbox} binding reaches. */
export interface ConnectedDevbox extends DevboxHandle {
  readonly devboxId: Effect.Effect<string, never, RuntimeContext>;
  readonly name: Effect.Effect<string, never, RuntimeContext>;
}
