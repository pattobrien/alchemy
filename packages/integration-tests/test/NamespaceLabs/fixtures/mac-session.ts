import * as Cloudflare from "@alchemy.run/cloudflare";
import { CreateDevbox } from "@alchemy.run/namespacelabs/CreateDevbox";
import { CreateDevboxHttp } from "@alchemy.run/namespacelabs/CreateDevboxHttp";
import { DevboxBlueprint } from "@alchemy.run/namespacelabs/DevboxBlueprint";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const macNamesFor = (stage: string) => {
  const base = `alchemy-mac-${stage}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .slice(0, 40)
    .replace(/-+$/, "");
  return { blueprint: base, devbox: `${base}-box` };
};

export const MacAgents = Effect.gen(function* () {
  return yield* DevboxBlueprint("MacSessionBlueprint", {
    name: macNamesFor(yield* Stage).blueprint,
    instance: {
      shape: {
        virtualCpu: 6,
        memoryMegabytes: 14336,
        machineArch: "arm64",
        os: "macos",
        selectors: [
          { name: "macos.version", value: "27.x" },
          { name: "macos.purpose", value: "githubrunner" },
        ],
      },
    },
    volumeSizeGb: 150,
    accessMode: "TENANT_WIDE",
    type: "TYPE_GENERAL",
    persistenceMode: "PERSISTENCE_MODE_WORKSPACE",
    busyEnsureMinimumDuration: "300s",
  });
});

const SHOT = `screencapture -x "$NAMESPACE_DEVBOX_WORKSPACE_DIR/alchemy-shot.png" && stat -f %z "$NAMESPACE_DEVBOX_WORKSPACE_DIR/alchemy-shot.png"`;

export default class MacSessionWorker extends Cloudflare.Worker<MacSessionWorker>()(
  "MacSessionWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const name = macNamesFor(yield* Stage).devbox;
    const devboxes = yield* CreateDevbox(yield* MacAgents);

    const existing = Effect.flatMap(devboxes.get(name), (devbox) =>
      devbox === undefined ? Effect.die(`devbox ${name} is missing`) : Effect.succeed(devbox),
    );

    const shot = Effect.gen(function* () {
      const devbox = yield* existing;
      const result = yield* devbox.exec(["/bin/sh", "-c", SHOT]);
      return {
        exitCode: result.exitCode,
        bytes: Number(result.stdout.trim()),
        stderr: result.stderr,
      };
    });

    const routes = (path: string) =>
      Effect.gen(function* () {
        switch (path) {
          case "/create": {
            const created = yield* devboxes.create({ name, idleTimeout: "10 minutes" });
            return { name: created.name };
          }
          case "/shot":
            return yield* shot;
          case "/stop": {
            const devbox = yield* existing;
            yield* devbox.stop();
            return { state: yield* devbox.state() };
          }
          case "/activate": {
            const devbox = yield* existing;
            yield* devbox.activate();
            return { state: yield* devbox.state() };
          }
          case "/expire": {
            yield* devboxes.expire(name);
            return { expired: name };
          }
        }
        return yield* Effect.die(`unknown route ${path}`);
      });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const path = new URL(request.url, "http://worker").pathname;
        return yield* routes(path).pipe(
          Effect.flatMap((body) => HttpServerResponse.json(body)),
          Effect.catchCause((cause) =>
            HttpServerResponse.json({ error: Cause.pretty(cause) }, { status: 500 }),
          ),
        );
      }),
    };
  }).pipe(Effect.provide(CreateDevboxHttp)),
) {}
