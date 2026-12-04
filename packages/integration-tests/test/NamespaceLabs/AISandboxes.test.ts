import * as Cloudflare from "@alchemy.run/cloudflare";
import * as NamespaceLabs from "@alchemy.run/namespacelabs";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import * as Alchemy from "alchemy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Exec, makeSuite, Ok, outOfBand } from "./fixtures/ai-sandboxes-oob.ts";
import { IDLE_TIMEOUT_SECONDS } from "./fixtures/ai-sandboxes-routes.ts";
import AISandboxesWorker from "./fixtures/ai-sandboxes.ts";

const providers = Layer.mergeAll(NamespaceLabs.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const STACK_NAME = "NamespaceLabsAISandboxesStack";

const Stack = Alchemy.Stack(
  STACK_NAME,
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* AISandboxesWorker;
    return { url: worker.url.as<string>(), stage: yield* Stage };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 30_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const { call, devboxesOf, onlyDevboxOf, expectGone, withinBudget, instanceOf } = makeSuite(
  STACK_NAME,
  stack,
);

const KEY_A = "ai-sbx-a";
const KEY_B = "ai-sbx-b";
const KEY_RACE = "ai-sbx-race";
const FILE = "/workspaces/ai-sandbox.txt";

const exec = (key: string, cmd: string) => call(`/exec/${key}`, Exec, { cmd });
const write = (key: string, text: string) => call(`/write/${key}`, Ok, { path: FILE, text });
const read = (key: string) =>
  Effect.map(
    call(`/read/${key}`, Schema.Struct({ text: Schema.String }), { path: FILE }),
    ({ text }) => text,
  );

const options = {
  tags: ["live", "provider:namespacelabs", "provider:cloudflare", "provider:ai"],
  exclusive: "namespacelabs:devboxes",
  timeout: 50_000,
} as const;

describe.sequential("AINamespaceLabs.Sandboxes", () => {
  test(
    "a tool call runs in the key's devbox, and reopening the key finds it with its files",
    Effect.gen(function* () {
      yield* withinBudget(KEY_A);
      expect(yield* exec(KEY_A, "id -un")).toMatchObject({ exitCode: 0, stdout: "devbox\n" });
      yield* write(KEY_A, "kept-4127");
      const first = yield* onlyDevboxOf(KEY_A);

      expect(yield* read(KEY_A)).toBe("kept-4127");
      expect((yield* onlyDevboxOf(KEY_A)).id).toBe(first.id);
    }).pipe(outOfBand),
    options,
  );

  test(
    "the devbox's idle setting is the Layer's, not the blueprint's",
    Effect.gen(function* () {
      yield* withinBudget(KEY_A);
      yield* exec(KEY_A, "true");
      const devbox = yield* onlyDevboxOf(KEY_A);
      const fetched = yield* privateDevbox.fetch({ name: devbox.name });
      expect(fetched.devbox?.busyEnsureMinimumDuration).toBe(`${IDLE_TIMEOUT_SECONDS}s`);
    }).pipe(outOfBand),
    options,
  );

  test(
    "tool calls on a warm sandbox only run commands, with no other Namespace API call",
    Effect.gen(function* () {
      yield* withinBudget(KEY_A);
      const warm = yield* call(
        `/warm/${KEY_A}`,
        Schema.Struct({
          exitCodes: Schema.Array(Schema.Number),
          devboxApi: Schema.Array(Schema.String),
          commands: Schema.Array(Schema.String),
        }),
        { n: "20" },
      );
      expect(warm.exitCodes).toEqual(Array.from({ length: 20 }, () => 0));
      expect(warm.devboxApi).toEqual([]);
      expect(warm.commands.length).toBeGreaterThanOrEqual(40);
    }).pipe(outOfBand),
    options,
  );

  test(
    "a different key gets a different devbox",
    Effect.gen(function* () {
      yield* withinBudget(KEY_B);
      const b = yield* exec(KEY_B, `test ! -e ${FILE}`);
      expect(b.exitCode).toBe(0);
      const devboxB = yield* onlyDevboxOf(KEY_B);
      for (const devbox of yield* devboxesOf(KEY_A)) {
        expect(devbox.id).not.toBe(devboxB.id);
        expect(devbox.name).not.toBe(devboxB.name);
      }

      yield* call(`/remove/${KEY_B}`, Ok);
      expect(yield* devboxesOf(KEY_B)).toEqual([]);
      yield* expectGone(devboxB.name);
    }).pipe(outOfBand),
    options,
  );

  test.skipIf(!!process.env.FAST)(
    "a tool call after Namespace stopped the devbox activates it again with its files",
    Effect.gen(function* () {
      yield* withinBudget(KEY_A);
      yield* write(KEY_A, "kept-4127");
      const devbox = yield* onlyDevboxOf(KEY_A);
      yield* privateDevbox.stop({ name: devbox.name });
      expect(yield* instanceOf(devbox.name)).toBe("");

      expect(yield* read(KEY_A)).toBe("kept-4127");
      expect(yield* instanceOf(devbox.name)).not.toBe("");
    }).pipe(outOfBand),
    options,
  );

  test.skipIf(!!process.env.FAST)(
    "suspend stops the devbox, and the next tool call resumes it with its files",
    Effect.gen(function* () {
      yield* withinBudget(KEY_A);
      yield* write(KEY_A, "kept-4127");
      const devbox = yield* onlyDevboxOf(KEY_A);
      yield* call(`/suspend/${KEY_A}`, Ok);
      yield* call(`/suspend/${KEY_A}`, Ok);
      expect(yield* instanceOf(devbox.name)).toBe("");

      expect(yield* read(KEY_A)).toBe("kept-4127");
      expect(yield* instanceOf(devbox.name)).not.toBe("");
    }).pipe(outOfBand),
    options,
  );

  test.skipIf(!!process.env.FAST)(
    "after remove, the next tool call gets an empty devbox",
    Effect.gen(function* () {
      yield* withinBudget(KEY_A);
      yield* write(KEY_A, "kept-4127");
      const before = yield* onlyDevboxOf(KEY_A);
      yield* call(`/remove/${KEY_A}`, Ok);
      yield* expectGone(before.name);

      expect(yield* exec(KEY_A, `test ! -e ${FILE}`)).toMatchObject({ exitCode: 0 });
      expect((yield* onlyDevboxOf(KEY_A)).id).not.toBe(before.id);
    }).pipe(outOfBand),
    options,
  );

  test(
    "remove expires the key's devbox, and removing again succeeds",
    Effect.gen(function* () {
      yield* withinBudget(KEY_A);
      yield* exec(KEY_A, "true");
      const before = yield* onlyDevboxOf(KEY_A);
      yield* call(`/remove/${KEY_A}`, Ok);
      yield* call(`/remove/${KEY_A}`, Ok);
      expect(yield* devboxesOf(KEY_A)).toEqual([]);
      yield* expectGone(before.name);
    }).pipe(outOfBand),
    options,
  );

  test(
    "concurrent opens of one key make one devbox",
    Effect.gen(function* () {
      yield* withinBudget(KEY_RACE);
      const [fromRequests, fromOneRequest] = yield* Effect.all(
        [
          Effect.all([exec(KEY_RACE, "echo ok"), exec(KEY_RACE, "echo ok")], {
            concurrency: 2,
          }),
          call(`/open-twice/${KEY_RACE}`, Schema.Array(Exec)),
        ],
        { concurrency: 2 },
      );
      for (const result of [...fromRequests, ...fromOneRequest]) {
        expect(result).toMatchObject({ exitCode: 0, stdout: "ok\n" });
      }
      yield* onlyDevboxOf(KEY_RACE);
    }).pipe(outOfBand),
    options,
  );

  test(
    "destroying the stack expires every devbox the Layer made",
    Effect.gen(function* () {
      yield* deploy(Stack);
      yield* withinBudget(KEY_RACE);
      yield* exec(KEY_RACE, "true");
      const devbox = yield* onlyDevboxOf(KEY_RACE);
      yield* destroy(Stack);
      for (const key of [KEY_A, KEY_B, KEY_RACE]) {
        expect(yield* devboxesOf(key)).toEqual([]);
      }
      yield* expectGone(devbox.name);
    }).pipe(outOfBand),
    options,
  );
});
