import * as Agent37 from "@alchemy.run/agent37";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export default class EffectSandbox extends Agent37.Sandbox<EffectSandbox>()(
  "EffectSandbox",
  {
    main: import.meta.url,
    public: true,
    env: { GREETING: "hello-from-effect" },
  },
  Effect.gen(function* () {
    return {
      fetch: Effect.gen(function* () {
        const greeting = yield* Config.String("GREETING");
        return yield* HttpServerResponse.json({ form: "effect", greeting, revision: "v1" });
      }).pipe(Effect.orDie),
    };
  }),
) {}
