import { expect } from "bun:test";
import * as Agent37 from "@alchemy.run/agent37";
import * as Test from "@alchemy.run/test/Bun";
import * as sandbox from "@distilled.cloud/agent37/sandbox";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import Stack from "../alchemy.run.ts";
import { VISITS_FILE } from "../src/Api.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Agent37.providers(),
  state: Alchemy.localState(),
});

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const Agent37Http = Layer.mergeAll(
  Agent37.fromAuthProvider().pipe(Layer.provide(Agent37.Agent37Auth)),
  FetchHttpClient.layer,
);

const Visits = Schema.Struct({ visits: Schema.Number });

const visits = (url: string) =>
  Effect.gen(function* () {
    const res = yield* Test.executeWhenReady(HttpClientRequest.get(url));
    expect(res.status).toBe(200);
    return (yield* HttpClientResponse.schemaBodyJson(Visits)(res)).visits;
  });

test(
  "the program serves at a public URL and counts visits on the sandbox's disk",
  Effect.gen(function* () {
    const { url, sandboxId } = yield* stack;
    const first = yield* visits(url);
    const second = yield* visits(url);
    expect(second).toBe(first + 1);

    const instance = yield* sandbox
      .getInstance({ id: sandboxId })
      .pipe(Effect.provide(Agent37Http));
    expect(instance.status).toBe("running");
    expect(instance.mount_path).toBe("/data");
    expect(instance.public_ports.map((port) => port.port)).toContain(3000);

    const onDisk = yield* sandbox
      .execInstance({ id: sandboxId, command: `cat ${VISITS_FILE}` })
      .pipe(Effect.provide(Agent37Http));
    expect(onDisk.stdout).toBe(String(second));
  }),
  { timeout: 180_000 },
);
