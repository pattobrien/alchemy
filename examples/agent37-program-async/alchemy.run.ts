import * as Agent37 from "@alchemy.run/agent37";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { Greeter } from "./src/Greeter.ts";

export default Alchemy.Stack(
  "Agent37SandboxAsyncExample",
  { providers: Agent37.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const greeter = yield* Greeter;
    return { url: greeter.url, sandboxId: greeter.sandboxId };
  }),
);
