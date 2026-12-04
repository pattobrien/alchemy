import * as Cloudflare from "@alchemy.run/cloudflare";
import { ConnectDevbox } from "@alchemy.run/namespacelabs/ConnectDevbox";
import { ConnectDevboxHttp } from "@alchemy.run/namespacelabs/ConnectDevboxHttp";
import * as Effect from "effect/Effect";
import { FromBlueprintBox, serve } from "./devbox-workers.ts";

export default class ConnectBlueprintWorker extends Cloudflare.Worker<ConnectBlueprintWorker>()(
  "ConnectBlueprintWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const box = yield* ConnectDevbox(yield* FromBlueprintBox);

    const routes = (path: string) =>
      Effect.gen(function* () {
        switch (path) {
          case "/exec": {
            yield* box.activate();
            const result = yield* box.exec("uname -s && id -un");
            return { stdout: result.stdout.trim(), exitCode: result.exitCode };
          }
        }
        return yield* Effect.die(`unknown route ${path}`);
      });

    return { fetch: serve(routes) };
  }).pipe(Effect.provide(ConnectDevboxHttp)),
) {}
