import * as Agent37 from "@alchemy.run/agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { REPO, Repo } from "./Images.ts";

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const sandboxes = yield* Agent37.CreateSandbox(Repo);

    const run = Effect.fn("run")(function* (command: string) {
      const sandbox = yield* Effect.acquireRelease(sandboxes.create(), (sandbox) =>
        Effect.ignore(sandbox.delete()),
      );
      return yield* sandbox.exec(command, { cwd: REPO, timeout: "1 minute" });
    });

    const owned = (user: string) =>
      Effect.map(sandboxes.list(), (all) =>
        all.filter((instance) => instance.metadata?.user === user),
      );

    const userSandbox = Effect.fn("userSandbox")(function* (user: string) {
      const [existing] = yield* owned(user);
      if (existing !== undefined) return yield* sandboxes.connect(existing.id);
      const sandbox = yield* sandboxes.create({
        name: `user-${user}`,
        metadata: { user },
        auto_sleep: true,
      });
      yield* sandbox.exec(["cp", "-r", REPO, "repo"]);
      return sandbox;
    });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");

        if (request.method === "POST" && url.pathname === "/run") {
          const result = yield* run(yield* request.text).pipe(Effect.scoped);
          return yield* HttpServerResponse.json(result);
        }

        const user = /^\/users\/(?<user>[a-z0-9-]+)$/.exec(url.pathname)?.groups?.user;
        if (request.method === "DELETE" && user !== undefined) {
          yield* Effect.forEach(yield* owned(user), (instance) => sandboxes.delete(instance.id));
          return HttpServerResponse.empty({ status: 204 });
        }

        const file = /^\/users\/(?<owner>[a-z0-9-]+)\/files\/(?<path>.+)$/.exec(
          url.pathname,
        )?.groups;
        if (file?.owner !== undefined && file.path !== undefined) {
          const sandbox = yield* userSandbox(file.owner);
          if (request.method === "PUT") {
            yield* sandbox.files.write(`repo/${file.path}`, yield* request.text);
          }
          const content = yield* sandbox.files.readText(`repo/${file.path}`);
          return yield* HttpServerResponse.json({ sandboxId: sandbox.sandboxId, content });
        }

        if (url.pathname === "/") return HttpServerResponse.text("ok");
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Agent37.CreateSandboxHttp)),
) {}
