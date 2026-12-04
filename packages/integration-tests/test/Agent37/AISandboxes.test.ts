import * as Agent37 from "@alchemy.run/agent37";
import { SANDBOX_KEY_METADATA } from "@alchemy.run/ai/Agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sandbox from "@distilled.cloud/agent37/sandbox";
import * as Alchemy from "alchemy";
import { Stage } from "alchemy/Stage";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import AIAgent37SandboxesWorker from "./fixtures/ai-sandboxes.ts";
import { outOfBand } from "./fixtures/out-of-band.ts";

const providers = Layer.mergeAll(Agent37.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const STACK_NAME = "Agent37AISandboxesStack";
const INSTANCES = "agent37:instances";
const KEY_A = "ai-sbx-a";
const KEY_B = "ai-sbx-b";
const KEY_RACE = "ai-sbx-race";
const FILE = "/home/node/ai-sandbox.txt";

const Stack = Alchemy.Stack(
  STACK_NAME,
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* AIAgent37SandboxesWorker;
    return { url: worker.url.as<string>(), stage: yield* Stage };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 60_000 });

const Exec = Schema.Struct({
  exitCode: Schema.Number,
  stdout: Schema.String,
  stderr: Schema.String,
});
const Ok = Schema.Struct({ ok: Schema.Boolean });

class NotPropagated extends Data.TaggedError("NotPropagated")<{ readonly status: number }> {}

const call = <S extends Schema.Top>(path: string, schema: S, query: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(HttpClientRequest.get(`${url}${path}`, { urlParams: query }))
      .pipe(
        Effect.flatMap((res) =>
          res.status === 404 || res.status === 503 || res.status === 522
            ? Effect.fail(new NotPropagated({ status: res.status }))
            : Effect.succeed(res),
        ),
        Effect.retry({
          while: (error) => error._tag === "NotPropagated",
          schedule: Schedule.exponential("500 millis"),
          times: 8,
        }),
      );
    const text = yield* response.text;
    expect({ path, status: response.status, text }).toMatchObject({ path, status: 200 });
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);
  });

const exec = (key: string, cmd: string) => call(`/exec/${key}`, Exec, { cmd });
const instanceIdOf = (key: string) =>
  Effect.map(exec(key, "printenv AGENT37_INSTANCE_ID"), (result) => result.stdout.trim());
const write = (key: string, text: string) => call(`/write/${key}`, Ok, { path: FILE, text });
const read = (key: string) =>
  Effect.map(
    call(`/read/${key}`, Schema.Struct({ text: Schema.String }), { path: FILE }),
    ({ text }) => text,
  );

const sandboxesOf = (key: string) =>
  Effect.gen(function* () {
    const { stage } = yield* stack;
    const { data } = yield* sandbox.listInstances({});
    return data.filter(
      (instance) =>
        instance.status !== "deleting" &&
        instance.status !== "deleted" &&
        instance.metadata?.[SANDBOX_KEY_METADATA] === key &&
        instance.metadata?.["alchemy::stack"] === STACK_NAME &&
        instance.metadata?.["alchemy::stage"] === stage,
    );
  }).pipe(outOfBand);

const onlySandboxOf = (key: string) =>
  Effect.gen(function* () {
    const found = yield* sandboxesOf(key);
    expect(found.map((instance) => instance.id)).toHaveLength(1);
    const [instance] = found;
    if (instance === undefined) return yield* Effect.die(`no sandbox for ${key}`);
    return instance;
  });

const expectGone = (id: string) =>
  sandbox.getInstance({ id }).pipe(
    Effect.map((instance) => instance.status),
    Effect.catchTag("ResourceNotFound", () => Effect.succeed("ResourceNotFound" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "ResourceNotFound",
      times: 20,
    }),
    Effect.map((status) => expect({ id, status }).toEqual({ id, status: "ResourceNotFound" })),
    outOfBand,
  );

const removeAll = Effect.forEach([KEY_A, KEY_B, KEY_RACE], (key) => call(`/remove/${key}`, Ok), {
  discard: true,
});

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    yield* removeAll;
    yield* destroy(Stack);
  }),
  { timeout: 90_000, exclusive: INSTANCES },
);

const options = { timeout: 120_000, exclusive: INSTANCES } as const;

describe.sequential(
  "AIAgent37.Sandboxes",
  { tags: ["live", "provider:agent37", "provider:ai", "provider:cloudflare"] },
  () => {
    test(
      "open creates the key's sandbox, and a second open returns the same one",
      Effect.gen(function* () {
        const first = yield* instanceIdOf(KEY_A);
        expect(first).toMatch(/^[a-z0-9]+$/);
        expect((yield* onlySandboxOf(KEY_A)).id).toBe(first);

        expect(yield* instanceIdOf(KEY_A)).toBe(first);
        const only = yield* onlySandboxOf(KEY_A);
        expect(only).toMatchObject({ id: first, name: KEY_A, status: "running" });
      }),
      options,
    );

    test(
      "a file written through exec survives suspend, and the next open wakes the sandbox",
      Effect.gen(function* () {
        yield* write(KEY_A, "kept-4127");
        const before = yield* onlySandboxOf(KEY_A);
        yield* call(`/suspend/${KEY_A}`, Ok);
        yield* call(`/suspend/${KEY_A}`, Ok);
        expect((yield* onlySandboxOf(KEY_A)).status).toBe("sleeping");

        const [elapsed, text] = yield* Effect.timed(read(KEY_A));
        yield* Effect.log(`read after suspend took ${elapsed}`);
        expect(text).toBe("kept-4127");
        expect(yield* onlySandboxOf(KEY_A)).toMatchObject({ id: before.id, status: "running" });
      }),
      options,
    );

    test(
      "a background command started through the layer streams its output to the end",
      Effect.gen(function* () {
        const streamed = yield* call(
          `/start/${KEY_A}`,
          Schema.Struct({ stdout: Schema.String, stderr: Schema.String, chunks: Schema.Number }),
          { cmd: "for i in 1 2 3; do echo line-$i; sleep 1; done; echo done-7 >&2" },
        );
        expect(streamed).toMatchObject({ stdout: "line-1\nline-2\nline-3\n", stderr: "done-7\n" });
        expect(streamed.chunks).toBeGreaterThanOrEqual(2);
      }),
      options,
    );

    test(
      "two keys give two sandboxes, and remove deletes one",
      Effect.gen(function* () {
        expect(yield* exec(KEY_B, `test ! -e ${FILE}`)).toMatchObject({ exitCode: 0 });
        const a = yield* onlySandboxOf(KEY_A);
        const b = yield* onlySandboxOf(KEY_B);
        expect(b.id).not.toBe(a.id);
        expect(yield* instanceIdOf(KEY_B)).toBe(b.id);

        yield* call(`/remove/${KEY_B}`, Ok);
        yield* call(`/remove/${KEY_B}`, Ok);
        expect(yield* sandboxesOf(KEY_B)).toEqual([]);
        yield* expectGone(b.id);
        expect((yield* onlySandboxOf(KEY_A)).id).toBe(a.id);
      }),
      options,
    );

    test(
      "concurrent opens of a new key converge on one sandbox",
      Effect.gen(function* () {
        const results = yield* call(`/open-twice/${KEY_RACE}`, Schema.Array(Exec));
        const ids = results.map((result) => result.stdout.trim());
        expect(ids).toHaveLength(2);
        expect(ids[0]).toBe(ids[1]);
        expect((yield* onlySandboxOf(KEY_RACE)).id).toBe(ids[0]);

        yield* call(`/remove/${KEY_RACE}`, Ok);
        yield* expectGone(ids[0] ?? "");
      }),
      options,
    );

    test(
      "remove deletes the key's sandbox, and the next open creates an empty one",
      Effect.gen(function* () {
        yield* write(KEY_A, "kept-4127");
        const before = yield* onlySandboxOf(KEY_A);
        yield* call(`/remove/${KEY_A}`, Ok);
        expect(yield* sandboxesOf(KEY_A)).toEqual([]);
        yield* expectGone(before.id);

        expect(yield* exec(KEY_A, `test ! -e ${FILE}`)).toMatchObject({ exitCode: 0 });
        const after = yield* onlySandboxOf(KEY_A);
        expect(after.id).not.toBe(before.id);

        yield* call(`/remove/${KEY_A}`, Ok);
        yield* expectGone(after.id);
      }),
      options,
    );
  },
);
