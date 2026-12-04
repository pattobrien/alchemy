import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Limrun from "@alchemy.run/limrun";
import { expect } from "@alchemy.run/test";
import * as limrun from "@distilled.cloud/limrun/limrun";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import PiLimrunApi from "./fixtures/workspaces/Limrun.ts";
import { workspaceSuite } from "./workspaceSuite.ts";

const limrunServices = Layer.mergeAll(
  Limrun.LimrunAuth,
  Limrun.fromAuthProvider(),
  FetchHttpClient.layer,
);

workspaceSuite({
  platform: "limrun",
  providers: Layer.mergeAll(Cloudflare.providers(), Limrun.providers()),
  api: PiLimrunApi,
  state: Alchemy.localState(),
  dir: "/Users/limrun/pi-workspace",
  removed: (key) =>
    Effect.gen(function* () {
      const name = `ai-sandboxes/${key}`;
      const assets = yield* limrun.listAssets({ nameFilter: name, kindFilter: "MacOSSnapshot" });
      expect(assets.filter((asset) => asset.name === name)).toEqual([]);
      const instances = yield* Stream.runCollect(
        limrun.listMacosInstances.items({ labelSelector: `key=${key}` }),
      );
      expect(
        Array.from(instances)
          .filter((instance) => !["terminating", "terminated"].includes(instance.status.state))
          .map((instance) => instance.metadata.id),
      ).toEqual([]);
    }).pipe(Effect.provide(limrunServices)),
});
