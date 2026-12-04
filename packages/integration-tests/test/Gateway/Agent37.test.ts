import * as Agent37 from "@alchemy.run/agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as E2B from "@alchemy.run/e2b";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type { Served } from "./conformance/app.ts";
import { expectGatewayed } from "./conformance/conformance.ts";
import GatewayedAgent37 from "./fixtures/agent37.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Agent37.providers(), E2B.providers(), Cloudflare.providers()),
});

const get = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.timeout("60 seconds"),
    Effect.flatMap((res) =>
      res.status === 200
        ? res.json
        : Effect.flatMap(res.text, (text) => Effect.fail(new Error(`${res.status}: ${text}`))),
    ),
    // A fresh workers.dev gateway can answer 404 for tens of seconds.
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 20 }),
    Effect.map((served) => served as unknown as Served),
  );

test.provider(
  "an Agent37 sandbox's bindings run in its gateway",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const sandbox = yield* stack.deploy(GatewayedAgent37);
      expectGatewayed(yield* get(sandbox.url), { gatewayHost: "workers.dev" });
      yield* stack.destroy();
    }),
  {
    tags: ["provider:agent37", "provider:e2b", "provider:cloudflare", "live"],
    timeout: 900_000,
    exclusive: "agent37:instances",
  },
);
