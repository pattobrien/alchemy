import * as AINamespaceLabs from "@alchemy.run/ai/NamespaceLabs";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { DevboxBlueprint } from "@alchemy.run/namespacelabs/DevboxBlueprint";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import { api, workspace } from "./workspace.ts";

const LinuxBase = Effect.gen(function* () {
  const stage = yield* Stage;
  return yield* DevboxBlueprint("PiNamespaceLabsBase", {
    name: `alchemy-pi-${stage}`
      .toLowerCase()
      .replaceAll(/[^a-z0-9-]+/g, "-")
      .slice(0, 63)
      .replace(/-+$/, ""),
    instance: {
      shape: { virtualCpu: 2, memoryMegabytes: 4096, machineArch: "amd64", os: "linux" },
      linux: { imageName: "builtin:default" },
    },
    volumeSizeGb: 10,
    accessMode: "USER_PRIVATE",
  });
});

export class PiNamespaceLabsWorkspace extends Cloudflare.DurableObject<PiNamespaceLabsWorkspace>()(
  "PiNamespaceLabsWorkspace",
  workspace(AINamespaceLabs.Sandboxes(LinuxBase)),
) {}

export default class PiNamespaceLabsApi extends Cloudflare.Worker<PiNamespaceLabsApi>()(
  "PiNamespaceLabsApi",
  { main: import.meta.url },
  api(PiNamespaceLabsWorkspace),
) {}
