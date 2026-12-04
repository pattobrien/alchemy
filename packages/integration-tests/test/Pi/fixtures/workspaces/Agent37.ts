import * as AIAgent37 from "@alchemy.run/ai/Agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { api, workspace } from "./workspace.ts";

export class PiAgent37Workspace extends Cloudflare.DurableObject<PiAgent37Workspace>()(
  "PiAgent37Workspace",
  workspace(AIAgent37.Sandboxes()),
) {}

export default class PiAgent37Api extends Cloudflare.Worker<PiAgent37Api>()(
  "PiAgent37Api",
  { main: import.meta.url },
  api(PiAgent37Workspace),
) {}
