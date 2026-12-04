import * as limrun from "@distilled.cloud/limrun/limrun";
import * as macos from "@distilled.cloud/limrun/macos";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { SandboxWaitTimedOut, SnapshotRestoreFailed } from "../Errors.ts";

/** The snapshot settings a sandbox restores from and saves under. */
export interface SnapshotSettings {
  readonly key: string;
  readonly restoreKeys?: ReadonlyArray<string>;
  readonly encryptionKey?: string | Redacted.Redacted<string>;
  readonly excludePaths?: ReadonlyArray<string>;
}

/** Alchemy's own folder in the guest, rebuilt on every deploy and holding the program's secrets. */
export const ALCHEMY_GUEST_DIR = "~/.alchemy";

const RESTORE_SETTLED: ReadonlyArray<string> = ["restored", "skipped", "failed"];

const SAVE_SETTLED: ReadonlyArray<limrun.MacOSSnapshotStatusSavePhase> = [
  "published",
  "skipped",
  "failed",
  "timed_out",
];

const isRestoreSettled = (status: macos.SnapshotStatus) =>
  RESTORE_SETTLED.includes(status.restore.phase);

const restoreRequest = (snapshot: SnapshotSettings): macos.RestoreSnapshotRequest => ({
  key: snapshot.key,
  ...(snapshot.restoreKeys === undefined ? {} : { restoreKeys: [...snapshot.restoreKeys] }),
  ...(snapshot.encryptionKey === undefined ? {} : { encryptionKey: snapshot.encryptionKey }),
  excludePaths: [...(snapshot.excludePaths ?? []), ALCHEMY_GUEST_DIR],
});

/**
 * Restore the snapshot into a ready sandbox once. The guest reports a restore
 * it has already taken, so a sandbox that was restored, or is restoring, is
 * followed rather than asked again.
 */
export const restoreSnapshot = Effect.fn(function* (
  sandboxId: string,
  snapshot: SnapshotSettings,
  note: (message: string) => Effect.Effect<void>,
) {
  const observed = yield* macos.getSnapshotStatus({});
  const started =
    observed.restore.phase === "disabled"
      ? yield* note(`Restoring snapshot ${snapshot.key}...`).pipe(
          Effect.andThen(macos.restoreSnapshot(restoreRequest(snapshot))),
        )
      : observed;
  const settled = isRestoreSettled(started)
    ? started
    : yield* macos.getSnapshotStatus({}).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: isRestoreSettled,
          times: 30,
        }),
      );
  const { phase, reason, message } = settled.restore;
  if (!isRestoreSettled(settled)) {
    return yield* new SandboxWaitTimedOut({
      message: `Sandbox ${sandboxId} was still restoring snapshot ${snapshot.key} (${phase}) after 60 seconds`,
      sandboxId,
      state: phase,
    });
  }
  if (phase === "failed") {
    return yield* new SnapshotRestoreFailed({
      message: `Sandbox ${sandboxId} could not restore snapshot ${snapshot.key}: ${
        message ?? reason ?? "no reason given"
      }`,
      sandboxId,
      key: snapshot.key,
      reason,
    });
  }
  return settled.restore;
});

/**
 * Wait for an ended sandbox to finish saving its snapshot. Limrun reports the
 * save on the instance only while it runs, so a sandbox without one returns
 * at once.
 */
export const waitUntilSaved = Effect.fn(function* (
  sandboxId: string,
  note: (message: string) => Effect.Effect<void>,
) {
  const saveOf = limrun.getMacosInstance({ id: sandboxId }).pipe(
    Effect.map((instance) => instance.status.snapshot?.save),
    Effect.catchTag("InstanceNotFound", () => Effect.undefined),
  );
  const isSettled = (save: limrun.MacOSSnapshotStatusSave | undefined) =>
    save === undefined || SAVE_SETTLED.includes(save.phase);
  const first = yield* saveOf;
  const save = isSettled(first)
    ? first
    : yield* note(`Waiting for sandbox ${sandboxId} to save its snapshot...`).pipe(
        Effect.andThen(
          saveOf.pipe(
            Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until: isSettled, times: 30 }),
          ),
        ),
      );
  if (save !== undefined && !isSettled(save)) {
    return yield* new SandboxWaitTimedOut({
      message: `Sandbox ${sandboxId} was still saving its snapshot (${save.phase}) 60 seconds after it ended`,
      sandboxId,
      state: save.phase,
    });
  }
  if (save?.phase === "failed" || save?.phase === "timed_out") {
    yield* note(
      `Sandbox ${sandboxId} saved no snapshot (${save.phase}): ${save.message ?? save.reason ?? "no reason given"}`,
    );
  }
  return save;
});
