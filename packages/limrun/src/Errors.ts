import * as Data from "effect/Data";

/** The sandbox ended while Alchemy waited for it to become ready. */
export class SandboxTerminated extends Data.TaggedError("Limrun.SandboxTerminated")<{
  readonly message: string;
  readonly sandboxId: string;
  readonly reason: string | undefined;
}> {}

/** The sandbox did not become ready, or did not end, within Alchemy's wait. */
export class SandboxWaitTimedOut extends Data.TaggedError("Limrun.SandboxWaitTimedOut")<{
  readonly message: string;
  readonly sandboxId: string;
  readonly state: string;
}> {}

/** Limrun could not restore the sandbox's disk snapshot. */
export class SnapshotRestoreFailed extends Data.TaggedError("Limrun.SnapshotRestoreFailed")<{
  readonly message: string;
  readonly sandboxId: string;
  readonly key: string;
  readonly reason: string | undefined;
}> {}

/** The sandbox's `role` lacks asset permissions its `snapshot` needs to restore or save. */
export class SnapshotPermissionsMissing extends Data.TaggedError(
  "Limrun.SnapshotPermissionsMissing",
)<{
  readonly message: string;
  readonly key: string;
  readonly missing: ReadonlyArray<string>;
}> {}

/** Limrun answered with something Alchemy can't use (a missing ETag). */
export class LimrunUnexpectedResponse extends Data.TaggedError("Limrun.UnexpectedResponse")<{
  readonly message: string;
}> {}

/** The sandbox's program didn't come up: it exited, or never answered on its port. */
export class ProgramStartFailed extends Data.TaggedError("Limrun.ProgramStartFailed")<{
  readonly message: string;
  readonly log: string;
}> {}

/** A program's environment has a name a shell can't export safely. */
export class InvalidEnvName extends Data.TaggedError("Limrun.InvalidEnvName")<{
  readonly message: string;
  readonly envName: string;
}> {}

/** Limrun's guest API has no stdin: a started process can't be written to. */
export class ProcessStdinUnsupported extends Data.TaggedError("Limrun.ProcessStdinUnsupported")<{
  readonly message: string;
  readonly execId: string;
}> {}

/** HTTP over a guest port forward is not implemented yet; `connect` gives raw TCP. */
export class PortFetchUnavailable extends Data.TaggedError("Limrun.PortFetchUnavailable")<{
  readonly message: string;
  readonly port: number;
}> {}

/** A command Alchemy ran in the guest for a file operation exited non-zero. */
export class GuestCommandFailed extends Data.TaggedError("Limrun.GuestCommandFailed")<{
  readonly message: string;
  readonly exitCode: number;
  readonly stderr: string;
}> {}

export const evalProbeBroken: number = "x";
