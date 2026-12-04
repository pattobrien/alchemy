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
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Agent37.providers()),
  state: Alchemy.localState(),
});

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const { executeWhenReady } = Test;
const user = `user-${Test.defaultStage()}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");

const Agent37Http = Layer.mergeAll(
  Agent37.fromAuthProvider().pipe(Layer.provide(Agent37.Agent37Auth)),
  FetchHttpClient.layer,
);

const ExecResult = Schema.Struct({ exitCode: Schema.Number, stdout: Schema.String });
const UserFile = Schema.Struct({ sandboxId: Schema.String, content: Schema.String });

const run = (url: string, command: string) =>
  executeWhenReady(
    HttpClientRequest.post(`${url}/run`).pipe(HttpClientRequest.bodyText(command)),
  ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(ExecResult)));

const userFile = (request: HttpClientRequest.HttpClientRequest) =>
  executeWhenReady(request).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(UserFile)));

const gone = (id: string) =>
  sandbox.getInstance({ id }).pipe(
    Effect.map((instance) => instance.status === "deleting" || instance.status === "deleted"),
    Effect.catchTag("ResourceNotFound", () => Effect.succeed(true)),
    Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until: (done) => done, times: 15 }),
    Effect.provide(Agent37Http),
  );

test(
  "runs each command in a fresh sandbox from the Repo template",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const repo = yield* run(url, "node -p \"require('./package.json').name\"");
    expect(repo).toEqual({ exitCode: 0, stdout: "@sindresorhus/is\n" });
    const pnpm = yield* run(url, "pnpm --version");
    expect(pnpm.exitCode).toBe(0);
  }),
  { timeout: 300_000 },
);

test(
  "keeps a user's changes in their own sandbox",
  Effect.gen(function* () {
    const { url, template } = yield* stack;
    const first = yield* userFile(
      HttpClientRequest.put(`${url}/users/${user}/files/notes.md`).pipe(
        HttpClientRequest.bodyText("hello"),
      ),
    );
    expect(first.content).toBe("hello");

    const second = yield* userFile(HttpClientRequest.get(`${url}/users/${user}/files/notes.md`));
    expect(second).toEqual(first);

    const instance = yield* sandbox
      .getInstance({ id: first.sandboxId })
      .pipe(Effect.provide(Agent37Http));
    expect(instance.template).toBe(template);
    expect(instance.metadata?.user).toBe(user);
    const onDisk = yield* sandbox
      .execInstance({ id: first.sandboxId, command: "cat repo/notes.md" })
      .pipe(Effect.provide(Agent37Http));
    expect(onDisk.stdout).toBe("hello");

    const fresh = yield* run(url, "test -f notes.md && echo yes || echo no");
    expect(fresh.stdout).toBe("no\n");

    const removed = yield* executeWhenReady(HttpClientRequest.delete(`${url}/users/${user}`));
    expect(removed.status).toBe(204);
    expect(yield* gone(first.sandboxId)).toBe(true);
  }).pipe(
    Effect.ensuring(
      Effect.gen(function* () {
        const { url } = yield* stack;
        yield* executeWhenReady(HttpClientRequest.delete(`${url}/users/${user}`));
      }).pipe(Effect.ignore),
    ),
  ),
  { timeout: 300_000 },
);
