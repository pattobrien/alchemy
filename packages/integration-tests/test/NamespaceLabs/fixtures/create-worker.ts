import * as Cloudflare from "@alchemy.run/cloudflare";
import { ConnectDevbox } from "@alchemy.run/namespacelabs/ConnectDevbox";
import { ConnectDevboxHttp } from "@alchemy.run/namespacelabs/ConnectDevboxHttp";
import { CreateDevbox } from "@alchemy.run/namespacelabs/CreateDevbox";
import { CreateDevboxHttp } from "@alchemy.run/namespacelabs/CreateDevboxHttp";
import { Devbox } from "@alchemy.run/namespacelabs/Devbox";
import { DevboxBlueprint } from "@alchemy.run/namespacelabs/DevboxBlueprint";
import {
  authorizeWith,
  bindingKey,
  readSecret,
} from "@alchemy.run/namespacelabs/internal/DevboxAccess";
import * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { BindingsBlueprint, flipTag, namesFor, SecondBlueprint, serve } from "./devbox-workers.ts";

export default class CreateWorker extends Cloudflare.Worker<CreateWorker>()(
  "CreateWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const names = namesFor(yield* Stage);
    const devboxes = yield* CreateDevbox(yield* BindingsBlueprint);
    const others = yield* CreateDevbox(yield* SecondBlueprint);

    const existing = (name: string) =>
      Effect.flatMap(devboxes.get(name), (devbox) =>
        devbox === undefined ? Effect.die(`devbox ${name} is missing`) : Effect.succeed(devbox),
      );

    const routes = (path: string) =>
      Effect.gen(function* () {
        switch (path) {
          case "/owner":
            return { ownerId: yield* devboxes.ownerId, otherOwnerId: yield* others.ownerId };
          case "/second-binding": {
            return {
              getOther: yield* flipTag(others.get(names.created)),
              expireOther: yield* flipTag(others.expire(names.created)),
              listed: (yield* others.list()).map((devbox) => devbox.name),
              listedByLabel: (yield* devboxes.list({ labels: { purpose: "none" } })).map(
                (devbox) => devbox.name,
              ),
            };
          }
          case "/interrupt": {
            const result = yield* Effect.match(
              devboxes.create({ name: names.interrupted }).pipe(Effect.timeout("2 seconds")),
              { onFailure: (error) => error._tag, onSuccess: () => "succeeded" },
            );
            return { error: result };
          }
          case "/create": {
            const created = yield* devboxes.create({
              name: names.created,
              idleTimeout: "15 minutes",
            });
            return { devboxId: created.devboxId, name: created.name };
          }
          case "/fork-before-stop": {
            const devbox = yield* existing(names.created);
            return { error: yield* flipTag(devbox.fork({ name: names.fork })) };
          }
          case "/concurrent": {
            const devbox = yield* existing(names.created);
            const runs = yield* Effect.all(
              Array.from({ length: 5 }, () => devbox.exec("id -un")),
              { concurrency: "unbounded" },
            );
            return { users: runs.map((result) => result.stdout.trim()) };
          }
          case "/exec": {
            const devbox = yield* existing(names.created);
            return { stdout: (yield* devbox.exec("echo ran")).stdout.trim() };
          }
          case "/hold-elapsed": {
            const devbox = yield* existing(names.created);
            yield* devbox.exec("true");
            const forced = yield* devbox.exec(
              'echo $(( $(date +%s) - 1 )) > "/tmp/alchemy-sandbox-$(id -u)/k/until" && echo forced',
            );
            return { stdout: forced.stdout.trim() };
          }
          case "/scoping": {
            return {
              getForeign: yield* flipTag(devboxes.get(names.connected)),
              expireForeign: yield* flipTag(devboxes.expire(names.connected)),
              listed: (yield* devboxes.list()).map((devbox) => devbox.name),
              missing: (yield* devboxes.get(`${names.created}-missing`)) === undefined,
            };
          }
          case "/lifecycle": {
            const devbox = yield* existing(names.created);
            const wrote = yield* devbox.exec(`echo kept > "$HOME/kept.txt" && echo wrote`);
            yield* devbox.stop();
            const stopped = yield* devbox.state();
            yield* devbox.activate();
            const read = yield* devbox.exec(`cat "$HOME/kept.txt"`);
            return {
              wrote: wrote.stdout.trim(),
              stopped,
              running: yield* devbox.state(),
              read: read.stdout.trim(),
            };
          }
          case "/stop": {
            const devbox = yield* existing(names.created);
            yield* devbox.stop();
            return { state: yield* devbox.state() };
          }
          case "/fork": {
            const devbox = yield* existing(names.created);
            const fork = yield* devbox.fork({ name: names.fork });
            const read = yield* fork.exec(`cat "$HOME/kept.txt"`);
            yield* fork.expire();
            return { name: fork.name, read: read.stdout.trim(), exitCode: read.exitCode };
          }
          case "/timeout": {
            return {
              error: yield* flipTag(
                devboxes.create({ name: names.timedOut, startTimeout: "1 second" }),
              ),
            };
          }
          case "/expire": {
            yield* devboxes.expire(names.created);
            return { expired: names.created };
          }
        }
        return yield* Effect.die(`unknown route ${path}`);
      });

    return { fetch: serve(routes) };
  }).pipe(Effect.provide(CreateDevboxHttp)),
) {}
