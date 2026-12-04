import * as Agent37 from "@alchemy.run/agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Layer from "effect/Layer";
import PiAgent37Api from "./fixtures/workspaces/Agent37.ts";
import { workspaceSuite } from "./workspaceSuite.ts";

workspaceSuite({
  platform: "agent37",
  providers: Layer.mergeAll(Cloudflare.providers(), Agent37.providers()),
  api: PiAgent37Api,
  state: Alchemy.localState(),
});
