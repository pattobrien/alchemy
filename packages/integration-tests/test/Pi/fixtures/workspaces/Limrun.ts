import * as AILimrun from "@alchemy.run/ai/Limrun";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { api, workspace } from "./workspace.ts";

export class PiLimrunWorkspace extends Cloudflare.DurableObject<PiLimrunWorkspace>()(
  "PiLimrunWorkspace",
  workspace(AILimrun.Sandboxes()),
) {}

export default class PiLimrunApi extends Cloudflare.Worker<PiLimrunApi>()(
  "PiLimrunApi",
  { main: import.meta.url },
  api(PiLimrunWorkspace),
) {}
