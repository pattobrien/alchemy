import * as AINamespaceLabs from "@alchemy.run/ai/NamespaceLabs";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { MacBase, sandboxWorker } from "./ai-sandboxes-routes.ts";

export default class AISandboxesMacWorker extends Cloudflare.Worker<AISandboxesMacWorker>()(
  "AISandboxesMacWorker",
  { main: import.meta.url },
  sandboxWorker(AINamespaceLabs.Sandboxes(MacBase)),
) {}
