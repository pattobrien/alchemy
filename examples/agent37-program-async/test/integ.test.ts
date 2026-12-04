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

const Greeting = Schema.Struct({ message: Schema.String });

test(
  "the plain handler serves with its env from the sandbox's own template",
  Effect.gen(function* () {
    const { url, sandboxId } = yield* stack;
    const res = yield* Test.executeWhenReady(HttpClientRequest.get(`${url}/?name=agent37`));
    expect(res.status).toBe(200);
    expect(yield* HttpClientResponse.schemaBodyJson(Greeting)(res)).toEqual({
      message: "hello, agent37",
    });

    const instance = yield* sandbox
      .getInstance({ id: sandboxId })
      .pipe(Effect.provide(Agent37Http));
    expect(instance.status).toBe("running");
    const template = yield* sandbox
      .getTemplate({ name: instance.template })
      .pipe(Effect.provide(Agent37Http));
    expect(template.default_port).toBe(3000);
  }),
  { timeout: 180_000 },
);
