import * as limrun from "@distilled.cloud/limrun/limrun";
import * as macos from "@distilled.cloud/limrun/macos";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import {
  SandboxWaitTimedOut,
  SnapshotPermissionsMissing,
  SnapshotRestoreFailed,
} from "../Errors.ts";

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

const RESTORE_STALL_SECONDS = 30;

const SAVE_STALL_SECONDS = 120;

/**
 * Poll every second until `isSettled`, for as long as `progressOf` keeps
 * changing; it stops early once `stallSeconds` polls in a row show no progress.
 */
const followWhileProgressing = <A, E, R>(
  poll: Effect.Effect<A, E, R>,
  isSettled: (value: A) => boolean,
  progressOf: (value: A) => string,
  stallSeconds: number,
) => {
  const loop = (value: A, idle: number): Effect.Effect<A, E, R> =>
    isSettled(value) || idle >= stallSeconds
      ? Effect.succeed(value)
      : Effect.sleep("1 second").pipe(
          Effect.andThen(poll),
          Effect.flatMap((next) =>
            loop(next, progressOf(next) === progressOf(value) ? idle + 1 : 0),
          ),
        );
  return (first: A) => loop(first, 0);
};

const restoreProgress = (status: macos.SnapshotStatus) =>
  `${status.restore.phase}:${status.restore.doneBytes ?? 0}`;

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
  const settled = yield* followWhileProgressing(
    macos.getSnapshotStatus({}),
    isRestoreSettled,
    restoreProgress,
    RESTORE_STALL_SECONDS,
  )(started);
  const { phase, reason, message, bytes, doneBytes } = settled.restore;
  if (!isRestoreSettled(settled)) {
    return yield* new SandboxWaitTimedOut({
      message: `Sandbox ${sandboxId}'s restore of snapshot ${snapshot.key} made no progress for ${RESTORE_STALL_SECONDS} seconds (${phase}, ${doneBytes ?? 0} of ${bytes ?? "unknown"} bytes)`,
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
  if (!isSettled(first)) yield* note(`Waiting for sandbox ${sandboxId} to save its snapshot...`);
  const save = yield* followWhileProgressing(
    saveOf,
    isSettled,
    (current) => current?.phase ?? "",
    SAVE_STALL_SECONDS,
  )(first);
  if (save !== undefined && !isSettled(save)) {
    return yield* new SandboxWaitTimedOut({
      message: `Sandbox ${sandboxId}'s snapshot save made no progress for ${SAVE_STALL_SECONDS} seconds (${save.phase})`,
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

const globPattern = (pattern: string) =>
  new RegExp(
    `^${pattern
      .replaceAll(/[.+^${}()|[\]\\]/g, "\\$&")
      .replaceAll("*", ".*")
      .replaceAll("?", ".")}$`,
  );

const grants = (permission: string, verb: string, name: string) => {
  const first = permission.indexOf(":");
  const last = permission.lastIndexOf(":");
  if (first < 0 || last === first) return false;
  const resource = permission.slice(0, first);
  const target = permission.slice(first + 1, last);
  if (resource !== "asset" || permission.slice(last + 1) !== verb) return false;
  return target === "*" || (target.startsWith("name/") && globPattern(target.slice(5)).test(name));
};

/**
 * Fail when a role leaves out a permission the snapshot needs. A permission
 * grants a verb on a name when it is `asset:*:<verb>` or `asset:name/<pattern>:<verb>`,
 * with `*` and `?` globs in the pattern.
 */
export const checkSnapshotPermissions = (
  snapshot: SnapshotSettings,
  permissions: ReadonlyArray<string>,
) => {
  const needed = [
    ...[snapshot.key, ...(snapshot.restoreKeys ?? [])].map((name) => ({ verb: "read", name })),
    ...["create", "upload", "update"].map((verb) => ({ verb, name: snapshot.key })),
  ];
  const missing = [
    ...new Set(
      needed
        .filter(
          ({ verb, name }) => !permissions.some((permission) => grants(permission, verb, name)),
        )
        .map(({ verb, name }) => `asset:name/${name}:${verb}`),
    ),
  ];
  return missing.length === 0
    ? Effect.void
    : Effect.fail(
        new SnapshotPermissionsMissing({
          message: `The sandbox's role can't restore and save snapshot ${snapshot.key}; add to role.permissions: ${missing.join(", ")}`,
          key: snapshot.key,
          missing,
        }),
      );
};
