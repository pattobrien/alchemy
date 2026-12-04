import * as AINamespaceLabs from "@alchemy.run/ai/NamespaceLabs";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { IDLE_TIMEOUT_SECONDS, LinuxBase, sandboxWorker } from "./ai-sandboxes-routes.ts";

export default class AISandboxesWorker extends Cloudflare.Worker<AISandboxesWorker>()(
  "AISandboxesWorker",
  { main: import.meta.url },
  sandboxWorker(
    AINamespaceLabs.Sandboxes(LinuxBase, { idleTimeout: `${IDLE_TIMEOUT_SECONDS} seconds` }),
  ),
) {}
