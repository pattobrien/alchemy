// alchemy.run.ts
import * as Limrun from "@alchemy.run/limrun";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Api from "./src/Api.ts";

export default Alchemy.Stack(
  "LimrunProgramExample",
  { providers: Limrun.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* Api;
    return { sandboxId: api.sandboxId };
  }),
);
