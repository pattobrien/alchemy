import type * as limrun from "@distilled.cloud/limrun/limrun";
import * as Duration from "effect/Duration";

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
