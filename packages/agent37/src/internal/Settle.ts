import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

export class NotSettled extends Data.TaggedError("Agent37.NotSettled")<{
  readonly resource: string;
  readonly state: string;
  readonly waited: Duration.Duration;
}> {
  override get message() {
    return `${this.resource} is still ${this.state} after ${Duration.format(this.waited)}.`;
  }
}

export const waitUntilSettled = <A, E, R>(options: {
  readonly resource: string;
  readonly observe: Effect.Effect<A, E, R>;
  readonly settled: (value: A) => boolean;
  readonly state: (value: A) => string;
  readonly spacing?: Duration.Input;
  readonly times?: number;
}) => {
  const spacing = Duration.fromInputUnsafe(options.spacing ?? "2 seconds");
  const times = options.times ?? 25;
  return options.observe.pipe(
    Effect.repeat({ schedule: Schedule.spaced(spacing), until: options.settled, times }),
    Effect.flatMap((value) =>
      options.settled(value)
        ? Effect.succeed(value)
        : Effect.fail(
            new NotSettled({
              resource: options.resource,
              state: options.state(value),
              waited: Duration.times(spacing, times),
            }),
          ),
    ),
  );
};
