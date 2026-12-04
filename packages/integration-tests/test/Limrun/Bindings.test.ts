import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Limrun from "@alchemy.run/limrun";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as limrun from "@distilled.cloud/limrun/limrun";
import * as Alchemy from "alchemy";
import { localState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { INSTANCES } from "./fixtures/limit.ts";
import { BindingBox } from "./fixtures/resources.ts";
import LimrunWorker from "./fixtures/worker.ts";

const providers = Layer.mergeAll(Limrun.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  limit: INSTANCES,
});

const Stack = Alchemy.Stack(
  "LimrunBindingsStack",
  { providers, state: localState() },
  Effect.gen(function* () {
    const box = yield* BindingBox;
    const worker = yield* LimrunWorker;
    return { url: worker.url.as<string>(), boxId: box.sandboxId };
  }),
);

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const tags = [
  "provider:limrun",
  "provider:limrun:bindings",
  "provider:cloudflare",
  "provider:cloudflare:worker",
  "live",
];

const get = <A>(path: string, decode: (body: unknown) => Effect.Effect<A, Schema.SchemaError>) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = yield* HttpClient.HttpClient;
    yield* HttpClient.filterStatusOk(client)
      .get(`${url}/health`)
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 10 }));
    const res = yield* client.get(`${url}${path}`);
    const body = yield* res.json;
    expect(body).not.toHaveProperty("error");
    expect(res.status).toBe(200);
    return yield* decode(body);
  });

const Exec = Schema.Struct({
  stdout: Schema.String,
  stderr: Schema.String,
  exitCode: Schema.Number,
});

const SandboxBody = Schema.Struct({
  sandboxId: Schema.String,
  labels: Schema.Record(Schema.String, Schema.String),
  foundIds: Schema.Array(Schema.String),
  ok: Exec,
  failedExitCode: Schema.Number,
  argv: Schema.String,
  fed: Schema.String,
  bigStdin: Schema.String,
  withEnv: Schema.String,
  inTmp: Schema.String,
  timedOutExitCode: Schema.Number,
  streamed: Exec,
  write: Schema.String,
  killedExitCode: Schema.Number,
  read: Schema.String,
  bytes: Schema.Array(Schema.Number),
  listed: Schema.Array(Schema.String),
  stat: Schema.Struct({
    path: Schema.String,
    type: Schema.String,
    size: Schema.optional(Schema.Number),
  }),
  statDirType: Schema.String,
  removed: Schema.String,
  missing: Schema.String,
  madeDirs: Schema.Array(Schema.String),
});

const BoxBody = Schema.Struct({ sandboxId: Schema.String, stdout: Schema.String });

const PortBody = Schema.Struct({
  status: Schema.String,
  body: Schema.String,
  fetched: Schema.String,
});

const observedState = (id: string) =>
  limrun.getMacosInstance({ id }).pipe(
    Effect.map((instance): string => instance.status.state),
    Effect.catchTag("InstanceNotFound", () => Effect.succeed("gone")),
    Effect.provide(
      Layer.mergeAll(Limrun.LimrunAuth, Limrun.fromAuthProvider(), FetchHttpClient.layer),
    ),
  );

describe("CreateSandbox", () => {
  test(
    "creates a labelled sandbox, runs commands, processes and file operations, and ends it",
    Effect.gen(function* () {
      const task = `bindings-${Test.defaultStage()}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
      const body = yield* get(`/sandbox?task=${task}`, Schema.decodeUnknownEffect(SandboxBody));
      expect(body.labels).toMatchObject({
        "alchemy.stack": "LimrunBindingsStack",
        "alchemy.stage": Test.defaultStage(),
        "alchemy.id": "LimrunWorker",
        task,
      });
      expect(body.foundIds).toContain(body.sandboxId);
      expect(body.ok).toEqual({ stdout: "out\n", stderr: "err\n", exitCode: 0 });
      expect(body.failedExitCode).toBe(3);
      expect(body.argv).toBe("it's|two words\n");
      expect(body.fed).toBe("fed via stdin\n");
      expect(body.bigStdin).toBe("400000");
      expect(body.withEnv).toBe("hi 'there'\n");
      expect(body.inTmp).toMatch(/\/tmp\n$/);
      expect(body.timedOutExitCode).toBe(124);
      expect(body.streamed).toEqual({ stdout: "line1\nline2\n", stderr: "oops\n", exitCode: 4 });
      expect(body.write).toBe("Limrun.ProcessStdinUnsupported");
      expect(body.killedExitCode).toBe(-1);
      expect(body.read).toBe("hello");
      expect(body.bytes).toEqual([0, 1, 2, 255]);
      expect(body.listed).toEqual(
        expect.arrayContaining(["/tmp/files/sub:directory", "/tmp/files/b.bin:file"]),
      );
      expect(body.stat).toMatchObject({ type: "file", size: 5 });
      expect(body.statDirType).toBe("directory");
      expect(body.removed).toBe("FileNotFound");
      expect(body.missing).toBe("FileNotFound");
      expect(body.madeDirs).toEqual(["directory", "directory", "directory"]);
      const state = yield* observedState(body.sandboxId);
      expect(["terminating", "terminated", "gone"]).toContain(state);
    }),
    { tags, timeout: 120_000 },
  );
});

describe("ConnectSandbox", () => {
  test(
    "runs commands and file operations in the declared sandbox",
    Effect.gen(function* () {
      const { boxId } = yield* stack;
      const body = yield* get("/box", Schema.decodeUnknownEffect(BoxBody));
      expect(body.sandboxId).toBe(boxId);
      expect(body.stdout).toBe("1\nlimrun\n");
    }),
    { tags, timeout: 120_000 },
  );

  test(
    "getTcpPort connects to a server in the guest; fetch is unavailable",
    Effect.gen(function* () {
      const body = yield* get("/box/port", Schema.decodeUnknownEffect(PortBody));
      expect(body.status).toMatch(/^HTTP\/1\.[01] 200/);
      expect(body.body).toBe("hello from the guest");
      expect(body.fetched).toBe("Limrun.PortFetchUnavailable");
    }),
    { tags, timeout: 120_000 },
  );
});
