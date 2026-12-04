import type { ExecEvent } from "@distilled.cloud/limrun/macos";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

/** What an execution printed, line by line with each line's newline, and its exit code (-1 without an exit event). */
export interface CollectedExec {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Collects an execution's events; a dropped connection replays them from the start. */
export const collectExec = <E extends { readonly _tag: string }, R>(
  events: Stream.Stream<ExecEvent, E, R>,
) =>
  Stream.runCollect(events).pipe(
    Effect.retry({
      while: (error) => error._tag === "ExecStreamClosed",
      schedule: Schedule.spaced("500 millis"),
      times: 3,
    }),
    Effect.map((all): CollectedExec => {
      let stdout = "";
      let stderr = "";
      let exitCode = -1;
      for (const event of all) {
        if (event._tag === "Stdout") stdout += `${event.line}\n`;
        else if (event._tag === "Stderr") stderr += `${event.line}\n`;
        else if (event._tag === "ExitCode") exitCode = event.exitCode;
      }
      return { exitCode, stdout, stderr };
    }),
  );
