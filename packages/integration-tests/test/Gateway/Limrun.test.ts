import * as Cloudflare from "@alchemy.run/cloudflare";
import * as E2B from "@alchemy.run/e2b";
import * as Limrun from "@alchemy.run/limrun";
import * as Test from "@alchemy.run/test/Alchemy";
import * as LimrunSdk from "@distilled.cloud/limrun";
import * as limrun from "@distilled.cloud/limrun/limrun";
import * as macos from "@distilled.cloud/limrun/macos";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { INSTANCES } from "../Limrun/fixtures/limit.ts";
import { expectGatewayed } from "./conformance/conformance.ts";
import GatewayedLimrun from "./fixtures/limrun.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Limrun.providers(), E2B.providers(), Cloudflare.providers()),
  limit: INSTANCES,
});

const Served = Schema.fromJsonString(
  Schema.Struct({
    teamId: Schema.String,
    metrics: Schema.Boolean,
    failure: Schema.String,
    apiKey: Schema.NullOr(Schema.String),
    gateway: Schema.NullOr(Schema.String),
  }),
);

/** GET the program from inside the guest, which has no inbound URL, retrying while it warms up. */
const ask = (sandboxId: string) =>
  Effect.gen(function* () {
    const instance = yield* limrun.getMacosInstance({ id: sandboxId });
    const { execId } = yield* macos
      .createExec({
        command: "run",
        commandLine: "curl -s --max-time 40 http://127.0.0.1:3000/",
        timeoutSeconds: 45,
      })
      .pipe(Effect.provide(LimrunSdk.instanceConnectionFor(instance)));
    const events = yield* Stream.runCollect(macos.streamExecEvents({ execId })).pipe(
      Effect.provide(LimrunSdk.instanceConnectionFor(instance)),
    );
    const stdout = Array.from(events)
      .flatMap((event) => (event._tag === "Stdout" ? [event.line] : []))
      .join("\n");
    return yield* Schema.decodeUnknownEffect(Served)(stdout);
  }).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 8 }));

test.provider(
  "a Limrun sandbox's bindings run in its gateway",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const sandbox = yield* stack.deploy(GatewayedLimrun);
      expectGatewayed(yield* ask(sandbox.sandboxId), { gatewayHost: "workers.dev" });
      yield* stack.destroy();
    }),
  {
    tags: ["provider:limrun", "provider:e2b", "provider:cloudflare", "live"],
    timeout: 120_000,
  },
);
