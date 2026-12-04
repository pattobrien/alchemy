// src/Api.ts
import * as Limrun from "@alchemy.run/limrun";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * An Effect program served from a Limrun macOS sandbox. It counts visits in
 * a file on the virtual machine's disk.
 */
export default class Api extends Limrun.Sandbox<Api>()(
  "Api",
  { main: import.meta.url, inactivityTimeout: "3 minutes", hardTimeout: "10 minutes" },
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = "visits.txt";
    return {
      fetch: Effect.gen(function* () {
        const previous = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => "0"));
        const visits = Number(previous) + 1;
        yield* fs.writeFileString(file, String(visits));
        const platform = yield* Effect.sync(() => process.platform);
        return yield* HttpServerResponse.json({ visits, platform });
      }).pipe(Effect.orDie),
    };
  }),
) {}
