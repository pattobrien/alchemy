import * as Agent37 from "@alchemy.run/agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Api from "./src/Api.ts";
import { Box } from "./src/Box.ts";

export default Alchemy.Stack(
  "Agent37WorkerSandboxExample",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Agent37.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const box = yield* Box;
    const api = yield* Api;
    return { url: api.url.as<string>(), sandboxId: box.sandboxId };
  }),
);
