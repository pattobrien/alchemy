import * as Cloudflare from "@alchemy.run/cloudflare";
import * as NamespaceLabs from "@alchemy.run/namespacelabs";
import * as Alchemy from "alchemy";
import * as Layer from "effect/Layer";
import PiNamespaceLabsApi from "./fixtures/workspaces/NamespaceLabs.ts";
import { workspaceSuite } from "./workspaceSuite.ts";

workspaceSuite({
  platform: "namespacelabs",
  providers: Layer.mergeAll(Cloudflare.providers(), NamespaceLabs.providers()),
  api: PiNamespaceLabsApi,
  state: Alchemy.localState(),
});
