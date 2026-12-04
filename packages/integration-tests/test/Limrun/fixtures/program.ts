import * as Limrun from "@alchemy.run/limrun";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export default class Agent extends Limrun.Sandbox<Agent>()(
  "Agent",
  {
    main: import.meta.url,
    inactivityTimeout: "3 minutes",
    hardTimeout: "10 minutes",
    env: { GREETING: "hello-from-limrun" },
  },
  Effect.gen(function* () {
    return {
      fetch: Effect.gen(function* () {
        const greeting = yield* Config.String("GREETING");
        const node = yield* Effect.sync(() => process.version);
        return yield* HttpServerResponse.json({ version: 1, greeting, node });
      }).pipe(Effect.orDie),
    };
  }),
) {}
