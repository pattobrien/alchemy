import * as Agent37 from "@alchemy.run/agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Box } from "./Box.ts";

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const box = yield* Agent37.ConnectSandbox(Box);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");

        if (request.method === "POST" && url.pathname === "/exec") {
          return yield* HttpServerResponse.json(yield* box.exec(yield* request.text));
        }

        const file = /^\/files\/(?<name>[a-z0-9.-]+)$/.exec(url.pathname)?.groups?.name;
        if (file !== undefined) {
          if (request.method === "PUT") {
            yield* box.files.write(`notes/${file}`, yield* request.text);
          }
          const content = yield* box.files.readText(`notes/${file}`);
          return yield* HttpServerResponse.json({ path: `notes/${file}`, content });
        }

        if (url.pathname === "/") return HttpServerResponse.text("ok");
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Agent37.ConnectSandboxHttp)),
) {}
