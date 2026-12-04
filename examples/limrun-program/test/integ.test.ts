import { expect } from "bun:test";
import * as Limrun from "@alchemy.run/limrun";
import * as Test from "@alchemy.run/test/Bun";
import * as LimrunSdk from "@distilled.cloud/limrun";
import * as limrun from "@distilled.cloud/limrun/limrun";
import * as macos from "@distilled.cloud/limrun/macos";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Limrun.providers(),
  state: Alchemy.localState(),
});

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const Served = Schema.fromJsonString(
  Schema.Struct({ visits: Schema.Number, platform: Schema.String }),
);

const visit = (sandboxId: string) =>
  Effect.gen(function* () {
    const instance = yield* limrun.getMacosInstance({ id: sandboxId });
    return yield* Effect.gen(function* () {
      const { execId } = yield* macos.createExec({
        command: "run",
        commandLine: "curl -s --max-time 5 http://127.0.0.1:3000/",
        timeoutSeconds: 10,
      });
      const events = yield* Stream.runCollect(macos.streamExecEvents({ execId }));
      const stdout = Array.from(events)
        .flatMap((event) => (event._tag === "Stdout" ? [event.line] : []))
        .join("\n");
      return yield* Schema.decodeUnknownEffect(Served)(stdout);
    }).pipe(Effect.provide(LimrunSdk.instanceConnectionFor(instance)));
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 8 }),
    Effect.provide(Layer.mergeAll(Limrun.CredentialsFromEnv, FetchHttpClient.layer)),
  );

test(
  "the program serves inside the macOS sandbox and counts visits on its disk",
  Effect.gen(function* () {
    const { sandboxId } = yield* stack;
    const first = yield* visit(sandboxId);
    expect(first.platform).toBe("darwin");
    expect((yield* visit(sandboxId)).visits).toBe(first.visits + 1);
  }),
  { timeout: 120_000 },
);
