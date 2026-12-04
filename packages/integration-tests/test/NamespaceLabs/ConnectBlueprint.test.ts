import * as Cloudflare from "@alchemy.run/cloudflare";
import { NamespaceLabsAuth } from "@alchemy.run/namespacelabs/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/namespacelabs/Credentials";
import { providers as namespaceLabsProviders } from "@alchemy.run/namespacelabs/Providers";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { listRevokableTokens } from "@distilled.cloud/namespacelabs/unstable/iam_token";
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
import ConnectBlueprintWorker from "./fixtures/connect-blueprint-worker.ts";
import { namesFor } from "./fixtures/devbox-workers.ts";

const providers = Layer.mergeAll(namespaceLabsProviders(), Cloudflare.providers());
const { test, deploy, destroy, afterAll } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "NamespaceLabsConnectBlueprint",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* ConnectBlueprintWorker;
    return { url: worker.url.as<string>(), stage: yield* Stage };
  }),
);

const outOfBand = Effect.provide(fromAuthProvider().pipe(Layer.provide(NamespaceLabsAuth)));

class NotPropagated extends Data.TaggedError("NotPropagated")<{ status: number }> {}

const Exec = Schema.Struct({ stdout: Schema.String, exitCode: Schema.Number });

const liveDevboxes = (stage: string) =>
  Effect.gen(function* () {
    const n = namesFor(stage);
    const devboxes = yield* Stream.runCollect(privateDevbox.list.items({}));
    return Array.from(devboxes)
      .filter((devbox) => devbox.name === n.fromBlueprint && devbox.destroyedAt === undefined)
      .map((devbox) => devbox.name);
  }).pipe(outOfBand);

describe.sequential(
  "NamespaceLabs ConnectDevbox on a devbox created from a blueprint resource",
  { tags: ["live", "provider:namespacelabs", "provider:cloudflare"] },
  () => {
    afterAll(destroy(Stack));

    test(
      "the blueprint carries a restricted workload token and no service, exec runs as devbox, destroy leaves nothing",
      Effect.gen(function* () {
        yield* destroy(Stack);
        const { url, stage } = yield* deploy(Stack);
        const n = namesFor(stage);

        const blueprint = yield* privateDevbox
          .fetchBlueprint({ name: n.connectBlueprint })
          .pipe(outOfBand);
        expect(blueprint.blueprint?.spec?.services ?? []).toEqual([]);
        expect(blueprint.blueprint?.spec?.workloadToken?.accessLevel).toBe(
          "ACCESS_LEVEL_RESTRICTED",
        );
        expect(yield* liveDevboxes(stage)).toEqual([n.fromBlueprint]);

        const client = yield* HttpClient.HttpClient;
        const res = yield* client.get(`${url}/exec`).pipe(
          Effect.flatMap((res) =>
            res.status === 404 || res.status === 503 || res.status === 522
              ? Effect.fail(new NotPropagated({ status: res.status }))
              : Effect.succeed(res),
          ),
          Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }),
        );
        const body = yield* res.json;
        yield* Effect.logInfo(`/exec -> ${res.status} ${JSON.stringify(body)}`);
        expect(res.status).toBe(200);
        const exec = yield* Schema.decodeUnknownEffect(Exec)(body);
        expect(exec.exitCode).toBe(0);
        expect(exec.stdout.split("\n")[0]).toBe("Linux");
        expect(exec.stdout.split("\n")[1]).toBe("devbox");

        yield* destroy(Stack);
        expect(yield* liveDevboxes(stage)).toEqual([]);
        yield* Effect.gen(function* () {
          const blueprints = yield* Stream.runCollect(privateDevbox.listBlueprints.items({}));
          expect(
            Array.from(blueprints).filter(
              (blueprint) => blueprint.spec?.name === n.connectBlueprint,
            ),
          ).toEqual([]);
          const tokens = yield* Stream.runCollect(listRevokableTokens.items({}));
          const active = Array.from(tokens).filter(
            (token) =>
              token.state === "ACTIVE" &&
              token.description?.startsWith("alchemy ConnectBlueprintWorker ") === true,
          );
          yield* Effect.logInfo(`active tokens left: ${active.length}`);
          expect(active).toEqual([]);
        }).pipe(outOfBand);
      }),
      { exclusive: "namespacelabs:devboxes", timeout: 30_000 },
    );
  },
);
