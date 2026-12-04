import * as Limrun from "@alchemy.run/limrun";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const props = {
  main: import.meta.url,
  inactivityTimeout: "3 minutes",
  hardTimeout: "10 minutes",
} as const;

const serve = Effect.gen(function* () {
  return {
    fetch: Effect.gen(function* () {
      const greeting = yield* Config.String("GREETING");
      const node = yield* Effect.sync(() => process.version);
      return yield* HttpServerResponse.json({ version: 2, greeting, node });
    }).pipe(Effect.orDie),
  };
});

export default class Agent extends Limrun.Sandbox<Agent>()(
  "Agent",
  { ...props, env: { GREETING: "hello-from-limrun" } },
  serve,
) {}

export class AgentNewGreeting extends Limrun.Sandbox<AgentNewGreeting>()(
  "Agent",
  { ...props, env: { GREETING: "hola-from-limrun" } },
  serve,
) {}
