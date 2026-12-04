import * as Agent37 from "@alchemy.run/agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Api from "./src/Api.ts";
import { Repo } from "./src/Images.ts";

export default Alchemy.Stack(
  "Agent37AgentSandboxExample",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Agent37.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const repo = yield* Repo;
    const api = yield* Api;
    return { url: api.url.as<string>(), template: repo.name };
  }),
);
