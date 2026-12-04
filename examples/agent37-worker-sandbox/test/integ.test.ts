import { expect } from "bun:test";
import * as Agent37 from "@alchemy.run/agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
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
  providers: Layer.mergeAll(Cloudflare.providers(), Agent37.providers()),
  state: Alchemy.localState(),
});

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const { executeWhenReady } = Test;

const Agent37Http = Layer.mergeAll(
  Agent37.fromAuthProvider().pipe(Layer.provide(Agent37.Agent37Auth)),
  FetchHttpClient.layer,
);

const ExecResult = Schema.Struct({
  exitCode: Schema.Number,
  stdout: Schema.String,
  stderr: Schema.String,
});

const Note = Schema.Struct({ path: Schema.String, content: Schema.String });

test(
  "the Worker runs commands in the declared sandbox",
  Effect.gen(function* () {
    const { url, sandboxId } = yield* stack;
    const res = yield* executeWhenReady(
      HttpClientRequest.post(`${url}/exec`).pipe(HttpClientRequest.bodyText("uname -s && whoami")),
    );
    expect(res.status).toBe(200);
    expect(yield* HttpClientResponse.schemaBodyJson(ExecResult)(res)).toEqual({
      exitCode: 0,
      stdout: "Linux\nnode\n",
      stderr: "",
    });

    const instance = yield* sandbox
      .getInstance({ id: sandboxId })
      .pipe(Effect.provide(Agent37Http));
    expect(instance.status).toBe("running");
    expect(instance.auto_sleep).toBe(true);
  }),
  { timeout: 180_000 },
);

test(
  "the Worker writes a file into the sandbox and reads it back",
  Effect.gen(function* () {
    const { url, sandboxId } = yield* stack;
    const put = yield* executeWhenReady(
      HttpClientRequest.put(`${url}/files/hello.md`).pipe(
        HttpClientRequest.bodyText("hello from the worker"),
      ),
    );
    expect(put.status).toBe(200);
    expect(yield* HttpClientResponse.schemaBodyJson(Note)(put)).toEqual({
      path: "notes/hello.md",
      content: "hello from the worker",
    });

    const get = yield* executeWhenReady(HttpClientRequest.get(`${url}/files/hello.md`));
    expect((yield* HttpClientResponse.schemaBodyJson(Note)(get)).content).toBe(
      "hello from the worker",
    );

    const onDisk = yield* sandbox
      .execInstance({ id: sandboxId, command: "cat notes/hello.md" })
      .pipe(Effect.provide(Agent37Http));
    expect(onDisk).toMatchObject({ exit_code: 0, stdout: "hello from the worker" });
  }),
  { timeout: 180_000 },
);
