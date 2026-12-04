import * as Cloudflare from "@alchemy.run/cloudflare";
import { NamespaceLabsAuth } from "@alchemy.run/namespacelabs/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/namespacelabs/Credentials";
import { providers as namespaceLabsProviders } from "@alchemy.run/namespacelabs/Providers";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import * as Alchemy from "alchemy";
import { Stage } from "alchemy/Stage";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import MacSessionWorker, { macNamesFor } from "./fixtures/mac-session.ts";

const providers = Layer.mergeAll(namespaceLabsProviders(), Cloudflare.providers());
const { test, deploy, destroy, afterAll } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "NamespaceLabsMacSession",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* MacSessionWorker;
    return { url: worker.url.as<string>(), stage: yield* Stage };
  }),
);

const outOfBand = Effect.provide(fromAuthProvider().pipe(Layer.provide(NamespaceLabsAuth)));

class NotPropagated extends Data.TaggedError("NotPropagated")<{ status: number }> {}

const call = <S extends Schema.Top>(url: string, path: string, schema: S) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const res = yield* client.get(`${url}${path}`).pipe(
      Effect.flatMap((res) =>
        res.status === 404 || res.status === 503 || res.status === 522
          ? Effect.fail(new NotPropagated({ status: res.status }))
          : Effect.succeed(res),
      ),
      Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }),
    );
    const body = yield* res.json;
    yield* Effect.logInfo(`${path} -> ${res.status} ${JSON.stringify(body)}`);
    expect({ path, status: res.status, body }).toMatchObject({ path, status: 200 });
    return yield* Schema.decodeUnknownEffect(schema)(body);
  });

const Shot = Schema.Struct({
  exitCode: Schema.Number,
  bytes: Schema.Number,
  stderr: Schema.String,
});
const State = Schema.Struct({ state: Schema.String });

describe.sequential(
  "NamespaceLabs CreateDevbox on macOS",
  { tags: ["live", "provider:namespacelabs", "provider:cloudflare"] },
  () => {
    afterAll(destroy(Stack));

    test(
      "create, screencapture, stop, activate, screencapture again, expire",
      Effect.gen(function* () {
        const { url, stage } = yield* deploy(Stack);
        const name = macNamesFor(stage).devbox;
        const alive = Array.from(
          yield* Stream.runCollect(privateDevbox.list.items({})).pipe(outOfBand),
        )
          .filter((devbox) => devbox.name === name && devbox.destroyedAt === undefined)
          .map((devbox) => devbox.name);
        yield* Effect.logInfo(
          `devboxes of this suite alive before the create: ${JSON.stringify(alive)}`,
        );
        expect(alive).toEqual([]);
        yield* call(url, "/create", Schema.Struct({ name: Schema.String }));
        const first = yield* call(url, "/shot", Shot);
        expect(first.exitCode).toBe(0);
        expect(first.bytes).toBeGreaterThan(0);
        const instanceOf = privateDevbox.fetch({ name, returnActivatedInstance: true }).pipe(
          Effect.map((response) => response.instanceId),
          outOfBand,
        );
        expect((yield* call(url, "/stop", State)).state).toBe("stopped");
        expect(yield* instanceOf).toBe("");
        expect((yield* call(url, "/activate", State)).state).toBe("running");
        expect(yield* instanceOf).not.toBe("");
        const second = yield* call(url, "/shot", Shot);
        expect(second.exitCode).toBe(0);
        expect(second.bytes).toBeGreaterThan(0);
        yield* call(url, "/expire", Schema.Struct({ expired: Schema.String }));
        const after = yield* privateDevbox.fetch({ name }).pipe(
          Effect.map((response) =>
            response.devbox?.destroyedAt === undefined ? "alive" : "destroyed",
          ),
          Effect.catchTag("DevboxNotFound", (error) => Effect.succeed(error._tag)),
          outOfBand,
        );
        expect(after).not.toBe("alive");
      }),
      { exclusive: "namespacelabs:devboxes", timeout: 130_000 },
    );
  },
);
