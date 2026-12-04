import * as AIAgent37 from "@alchemy.run/ai/Agent37";
import { sandboxOf, Sandboxes } from "@alchemy.run/ai/Sandbox";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Stream from "effect/Stream";

/** `/<action>/<key>`: each action is what a harness does for one tool call or sandbox verb. */
const routes = Effect.gen(function* () {
  const sandboxes = yield* Sandboxes;
  const toolCall = Effect.fn(function* (key: string) {
    return sandboxOf(yield* sandboxes.open(key));
  });

  return {
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest;
      const url = new URL(request.url, "http://worker");
      const [, action, key] = url.pathname.split("/");
      const param = (name: string) => url.searchParams.get(name) ?? "";
      if (key === undefined) return HttpServerResponse.text("not found", { status: 404 });
      switch (action) {
        case "exec":
          return yield* HttpServerResponse.json(
            yield* (yield* toolCall(key)).exec(["/bin/sh", "-c", param("cmd")]),
          );
        case "write":
          yield* (yield* toolCall(key)).writeFile(param("path"), param("text"));
          return yield* HttpServerResponse.json({ ok: true });
        case "read":
          return yield* HttpServerResponse.json({
            text: yield* (yield* toolCall(key)).readTextFile(param("path")),
          });
        case "open-twice": {
          const both = yield* Effect.all([toolCall(key), toolCall(key)], { concurrency: 2 });
          return yield* HttpServerResponse.json(
            yield* Effect.forEach(both, (sandbox) => sandbox.exec("printenv AGENT37_INSTANCE_ID")),
          );
        }
        case "start": {
          const handle = yield* sandboxes.open(key);
          const decoder = { stdout: new TextDecoder(), stderr: new TextDecoder() };
          const text = { stdout: "", stderr: "" };
          const chunks = { stdout: 0, stderr: 0 };
          yield* Effect.scoped(
            Effect.gen(function* () {
              const process = yield* handle.start(["sh", "-c", param("cmd")]);
              yield* Stream.runForEach(process.output, (chunk) =>
                Effect.sync(() => {
                  text[chunk.fd] += decoder[chunk.fd].decode(chunk.data, { stream: true });
                  chunks[chunk.fd] += 1;
                }),
              );
            }),
          );
          return yield* HttpServerResponse.json({ ...text, chunks: chunks.stdout + chunks.stderr });
        }
        case "suspend":
          yield* sandboxes.suspend(key);
          return yield* HttpServerResponse.json({ ok: true });
        case "remove":
          yield* sandboxes.remove(key);
          return yield* HttpServerResponse.json({ ok: true });
        default:
          return HttpServerResponse.text("not found", { status: 404 });
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
      ),
    ),
  };
});

export default class AIAgent37SandboxesWorker extends Cloudflare.Worker<AIAgent37SandboxesWorker>()(
  "AIAgent37SandboxesWorker",
  { main: import.meta.url },
  routes.pipe(Effect.provide(AIAgent37.Sandboxes())),
) {}
