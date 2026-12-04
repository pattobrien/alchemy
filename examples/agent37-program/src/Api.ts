import * as Agent37 from "@alchemy.run/agent37";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const VISITS_FILE = "/data/visits.txt";

export default class Api extends Agent37.Sandbox<Api>()(
  "Api",
  { main: import.meta.url, public: true, mountPath: "/data" },
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return {
      fetch: Effect.gen(function* () {
        const previous = yield* fs
          .readFileString(VISITS_FILE)
          .pipe(Effect.orElseSucceed(() => "0"));
        const visits = Number(previous) + 1;
        yield* fs.writeFileString(VISITS_FILE, String(visits));
        return yield* HttpServerResponse.json({ visits });
      }).pipe(Effect.orDie),
    };
  }),
) {}
