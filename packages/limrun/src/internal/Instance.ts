import type * as limrun from "@distilled.cloud/limrun/limrun";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { SandboxTerminated, SandboxWaitTimedOut } from "../Errors.ts";

/** Whether an instance in this state has ended for good. */
export const isGone = (state: limrun.MacOSInstanceState) =>
  state === "terminating" || state === "terminated";

/** A duration as the Go duration string Limrun reads. Zero is `"0"`: no limit. */
export const toGoDuration = (input: Duration.Input) => {
  const millis = Math.round(Duration.toMillis(Duration.fromInputUnsafe(input)));
  if (millis === 0) return "0";
  const hours = Math.floor(millis / 3_600_000);
  const minutes = Math.floor((millis % 3_600_000) / 60_000);
  const seconds = Math.floor((millis % 60_000) / 1000);
  const rest = millis % 1000;
  return [
    hours > 0 ? `${hours}h` : "",
    minutes > 0 ? `${minutes}m` : "",
    seconds > 0 ? `${seconds}s` : "",
    rest > 0 ? `${rest}ms` : "",
  ].join("");
};

/**
 * Polls an instance until it is ready, for up to 60 seconds. Fails with
 * `SandboxTerminated` when Limrun ends it first, and `SandboxWaitTimedOut`
 * when it is still not ready.
 */
export const waitUntilReady = Effect.fn(function* <E, R>(
  get: (id: string) => Effect.Effect<limrun.MacOSInstance, E, R>,
  instance: limrun.MacOSInstance,
) {
  const current =
    instance.status.state === "ready"
      ? instance
      : yield* get(instance.metadata.id).pipe(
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
