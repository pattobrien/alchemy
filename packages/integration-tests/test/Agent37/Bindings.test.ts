import * as NodeCrypto from "node:crypto";
import * as Agent37 from "@alchemy.run/agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sandbox from "@distilled.cloud/agent37/sandbox";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { outOfBand } from "./fixtures/out-of-band.ts";
import {
  binaryPayload,
  BindingsBox,
  CREATED_NAME,
  ECHO_PORT,
  largePayload,
  LARGE_SIZE,
  REDIRECT_TARGET,
  STDERR_LINES,
  STDOUT_LINES,
} from "./fixtures/resources.ts";
import Agent37BindingsWorker from "./fixtures/worker.ts";

const providers = Layer.mergeAll(Agent37.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const INSTANCES = "agent37:instances";
const STACK_NAME = "Agent37BindingsStack";
const EXEC_BODY_CAP = 1_048_530;

const Stack = Alchemy.Stack(
  STACK_NAME,
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const box = yield* BindingsBox;
    const worker = yield* Agent37BindingsWorker;
    return { url: worker.url.as<string>(), boxId: box.sandboxId };
  }),
);

const stack = beforeAll(deploy(Stack), { exclusive: INSTANCES });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { exclusive: INSTANCES });

const get = <A>(path: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = HttpClient.filterStatus(
      yield* HttpClient.HttpClient,
      (status) => status !== 404,
    );
    const res = yield* client
      .get(`${url}${path}`)
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 6 }));
    const body = (yield* res.json) as A & { error?: string };
    expect(body.error).toBeUndefined();
    expect(res.status).toBe(200);
    return body;
  });

const run = (id: string, command: string) =>
  sandbox.execInstance({ id, command }).pipe(
    Effect.map((result) => ({ exitCode: result.exit_code, stdout: result.stdout ?? "" })),
    outOfBand,
  );

const killGroup = (id: string, pid: number) => Effect.ignore(run(id, `kill -s TERM -- -${pid}`));

const deleteCreated = Effect.gen(function* () {
  const { data } = yield* sandbox.listInstances({});
  const created = data.filter(
    (instance) =>
      instance.metadata?.["alchemy::stack"] === STACK_NAME &&
      instance.metadata?.["alchemy::stage"] === Test.defaultStage() &&
      instance.metadata?.["alchemy::id"] === "Agent37BindingsWorker",
  );
  for (const instance of created) {
    yield* sandbox
      .deleteInstance({ id: instance.id })
      .pipe(Effect.catchTag("ResourceNotFound", () => Effect.void));
  }
}).pipe(outOfBand, Effect.ignore);

const sha256 = (bytes: Uint8Array) =>
  Effect.sync(() => NodeCrypto.createHash("sha256").update(bytes).digest("hex"));

const observe = (id: string) =>
  sandbox.getInstance({ id }).pipe(
    Effect.map((instance): sandbox.Instance | undefined =>
      instance.status === "deleting" || instance.status === "deleted" ? undefined : instance,
    ),
    Effect.catchTag("ResourceNotFound", () => Effect.undefined),
    outOfBand,
  );

interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

describe(
  "Agent37 bindings",
  { tags: ["live", "provider:agent37", "provider:agent37:sandbox", "provider:cloudflare"] },
  () => {
    describe("ConnectSandbox", () => {
      test(
        "runs commands with env, argv, cwd, stdin and a timeout",
        Effect.gen(function* () {
          const { boxId } = yield* stack;
          const body = yield* get<{
            sandboxId: string;
            streams: ExecResult;
            failed: ExecResult;
            env: ExecResult;
            argv: ExecResult;
            cwd: ExecResult;
            stdin: ExecResult;
            timedOut: string;
            marker: ExecResult;
            ignoresTerm: string;
            badEnvName: string;
          }>("/connect/exec");
          expect(body.sandboxId).toBe(boxId);
          expect(body.streams).toEqual({
            exitCode: 0,
            stdout: "out\n",
            stderr: "err\n",
            truncated: false,
          });
          expect(body.failed.exitCode).toBe(3);
          expect(body.env.stdout).toBe("hi 'there'");
          expect(body.argv.stdout).toBe("it's|two words");
          expect(body.cwd.stdout).toBe("/tmp\n");
          expect(body.stdin.stdout).toBe("fed via stdin");
          expect(body.timedOut).toBe("Agent37.ExecTimedOut");
          expect(body.marker.exitCode).toBe(0);
          expect(body.ignoresTerm).toBe("Agent37.ExecTimedOut");
          expect(body.badEnvName).toBe("Agent37.InvalidEnvName");

          const marker = yield* run(boxId, "cat /tmp/bindings-exec-marker");
          expect(marker).toEqual({ exitCode: 0, stdout: "ran-by-worker\n" });
        }),
        { timeout: 120_000, exclusive: INSTANCES },
      );

      test(
        "writes and reads text, binary and multi-piece files",
        Effect.gen(function* () {
          const { boxId } = yield* stack;
          const body = yield* get<{
            text: string;
            largeLength: number;
            largeMatches: boolean;
            binaryMatches: boolean;
            listed: string[];
            stat: { path: string; type: string; size?: number };
            removed: string;
            missing: string;
            dangling: string;
          }>("/connect/files");
          expect(body.text).toBe("hello\nworld");
          expect(body.largeLength).toBe(LARGE_SIZE);
          expect(body.largeMatches).toBe(true);
          expect(body.binaryMatches).toBe(true);
          expect(body.listed).toEqual([
            "directory:/tmp/bindings/sub",
            "file:/tmp/bindings/binary.bin",
            "file:/tmp/bindings/large.bin",
            "file:/tmp/bindings/text.txt",
          ]);
          expect(body.stat).toEqual({ path: "/tmp/bindings/text.txt", type: "file", size: 11 });
          expect(body.removed).toBe("Agent37.SandboxFileNotFound");
          expect(body.missing).toBe("Agent37.SandboxFileNotFound");
          expect(body.dangling).toBe("Agent37.SandboxFileNotFound");

          const sums = yield* run(
            boxId,
            "cd /tmp/bindings && sha256sum large.bin binary.bin | cut -d' ' -f1",
          );
          const largeSum = yield* sha256(largePayload());
          const binarySum = yield* sha256(binaryPayload());
          expect(sums.stdout.trim().split("\n")).toEqual([largeSum, binarySum]);
          const staged = yield* run(boxId, "ls -a /tmp /tmp/bindings | grep -c alchemy-");
          expect(staged.stdout.trim()).toBe("0");
        }),
        { timeout: 120_000, exclusive: INSTANCES },
      );

      test(
        "fetches a port served in the sandbox, with the key stripped by the edge",
        Effect.gen(function* () {
          const { boxId } = yield* stack;
          const body = yield* get<{
            url: string;
            status: number;
            echoed: {
              method: string;
              path: string;
              query: Record<string, string>;
              headers: Record<string, string>;
              body: string;
            };
            serverPid: number;
          }>("/connect/port");
          yield* Effect.gen(function* () {
            expect(body.url).toBe(`https://${boxId}-${ECHO_PORT}.agent37.app`);
            expect(body.status).toBe(201);
            expect(body.echoed).toMatchObject({
              method: "POST",
              path: "/echo/client",
              query: { a: "1", b: "two" },
              body: "client body",
            });
            expect(body.echoed.headers["x-agent37-key"]).toBeUndefined();

            const local = yield* run(
              boxId,
              `python3 -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:${ECHO_PORT}/out-of-band').read().decode())"`,
            );
            expect(JSON.parse(local.stdout)).toMatchObject({ method: "GET", path: "/out-of-band" });
          }).pipe(Effect.ensuring(killGroup(boxId, body.serverPid)));
        }),
        { timeout: 120_000, exclusive: INSTANCES },
      );

      test(
        "returns a sandbox port's cross-origin redirect without following it",
        Effect.gen(function* () {
          const { boxId } = yield* stack;
          const body = yield* get<{ status: number; location: string; serverPid: number }>(
            "/connect/redirect",
          );
          expect(body.status).toBe(302);
          expect(body.location).toBe(REDIRECT_TARGET);
          const server = yield* run(boxId, `kill -0 -${body.serverPid}`);
          expect(server.exitCode).not.toBe(0);
        }),
        { timeout: 120_000, exclusive: INSTANCES },
      );

      test(
        "stops, resumes, sleeps and wakes the sandbox, keeping its files",
        Effect.gen(function* () {
          const { boxId } = yield* stack;
          const body = yield* get<{
            stopped: string;
            whileStopped: string;
            resumed: string;
            afterResume: string;
            slept: string;
            woke: string;
          }>("/connect/lifecycle");
          expect(body).toEqual({
            stopped: "stopped",
            whileStopped: "InvalidRequest",
            resumed: "running",
            afterResume: "kept across stop",
            slept: "sleeping",
            woke: "kept across stop",
          });

          const instance = yield* observe(boxId);
          expect(instance?.status).toBe("running");
          const kept = yield* run(boxId, "cat survivor.txt");
          expect(kept).toEqual({ exitCode: 0, stdout: "kept across stop" });
        }),
        { timeout: 120_000, exclusive: INSTANCES },
      );
    });

    describe("ConnectSandbox processes", () => {
      test(
        "streams a background command's output in order until it exits",
        Effect.gen(function* () {
          const { boxId } = yield* stack;
          const body = yield* get<{
            processId: number;
            chunks: number;
            stdout: string;
            stderr: string;
            exit: { exitCode: number };
          }>("/connect/start/stream");
          expect(body.stdout).toBe("line-1\nline-2\nline-3\nline-4\nline-5\n");
          expect(body.stderr).toBe("err-1\nerr-2\nerr-3\nerr-4\nerr-5\n");
          expect(body.chunks).toBeGreaterThan(2);
          expect(body.exit).toEqual({ exitCode: 7 });

          const cleaned = yield* run(
            boxId,
            `[ -e /tmp/.alchemy-agent37/proc/${body.processId} ] || echo cleaned; kill -0 ${body.processId} 2>/dev/null || echo gone`,
          );
          expect(cleaned.stdout).toBe("cleaned\ngone\n");
        }),
        { timeout: 120_000, exclusive: INSTANCES },
      );

      test(
        "streams output past one poll without losing or repeating any of it",
        Effect.gen(function* () {
          const body = yield* get<{
            chunks: number;
            stdoutLength: number;
            stderrLength: number;
            stdoutExact: boolean;
            stderrExact: boolean;
            exit: { exitCode: number };
          }>("/connect/start/large");
          const length = (lines: number) =>
            Array.from({ length: lines }, (_, i) => `${i + 1}\n`).join("").length;
          expect(body.stdoutLength).toBe(length(STDOUT_LINES));
          expect(body.stderrLength).toBe(length(STDERR_LINES));
          expect(body.stdoutExact).toBe(true);
          expect(body.stderrExact).toBe(true);
          expect(body.chunks).toBeGreaterThanOrEqual(5);
          expect(body.exit).toEqual({ exitCode: 0 });
        }),
        { timeout: 120_000, exclusive: INSTANCES },
      );

      test(
        "kills an attached command and everything it started",
        Effect.gen(function* () {
          const { boxId } = yield* stack;
          const body = yield* get<{
            processId: number;
            attachedId: string;
            runningExit: number;
            exit: { exitCode: number };
            output: { chunks: number; stdout: string; stderr: string };
            killAgain: string;
            notStarted: string;
            reattached: string;
          }>("/connect/start/kill");
          expect(body.attachedId).toBe(String(body.processId));
          expect(body.runningExit).toBe(0);
          expect(body.exit).toEqual({ exitCode: 143 });
          expect(body.output).toEqual({ chunks: 0, stdout: "", stderr: "" });
          expect(body.killAgain).toBe("succeeded");
          expect(body.notStarted).toBe("Agent37.SandboxProcessNotFound");
          expect(body.reattached).toBe("Agent37.SandboxProcessNotFound");

          const group = yield* run(boxId, `kill -0 -${body.processId}`);
          expect(group.exitCode).not.toBe(0);
          const leader = yield* run(boxId, `kill -0 ${body.processId}`);
          expect(leader.exitCode).not.toBe(0);
        }),
        { timeout: 120_000, exclusive: INSTANCES },
      );
    });

    describe("execInstance body cap", () => {
      test(
        "answers a body one byte over the cap with the typed InvalidRequest",
        Effect.gen(function* () {
          const { boxId } = yield* stack;
          const commandOfBody = (bytes: number) =>
            `: '${"a".repeat(bytes - JSON.stringify({ command: ": ''" }).length)}'`;
          const atCap = yield* sandbox
            .execInstance({ id: boxId, command: commandOfBody(EXEC_BODY_CAP) })
            .pipe(outOfBand);
          expect(atCap.exit_code).toBe(0);
          const over = yield* sandbox
            .execInstance({ id: boxId, command: commandOfBody(EXEC_BODY_CAP + 1) })
            .pipe(Effect.flip, outOfBand);
          expect(over._tag).toBe("InvalidRequest");
          expect(over.message).toBe("The request body must be at most 1 MB.");
        }),
        { timeout: 120_000, exclusive: INSTANCES },
      );
    });

    describe("CreateSandbox", () => {
      test(
        "creates a sandbox, works in it, lists only its own, and deletes it",
        Effect.gen(function* () {
          const { boxId } = yield* stack;
          yield* deleteCreated;
          const opened = yield* get<{
            sandboxId: string;
            metadata: Record<string, string>;
            whoami: string;
            listed: string[];
            foreign: string;
            foreignDelete: string;
          }>("/create/open");
          const created = opened.sandboxId;
          const checked = yield* Effect.exit(
            Effect.gen(function* () {
              expect(opened.whoami).toBe("node\n");
              expect(opened.listed).toEqual([created]);
              expect(opened.foreign).toBe("Agent37.SandboxNotOwned");
              expect(opened.foreignDelete).toBe("Agent37.SandboxNotOwned");
              expect(opened.metadata).toMatchObject({
                "alchemy::stack": STACK_NAME,
                "alchemy::stage": Test.defaultStage(),
                "alchemy::id": "Agent37BindingsWorker",
              });
              expect(opened.metadata["alchemy::binding"]).toMatch(/^CreateSandbox\(/);

              const instance = yield* observe(created);
              expect(instance?.name).toBe(CREATED_NAME);
              expect(instance?.template).toBe("agent37-base");
              expect(instance?.metadata).toMatchObject(opened.metadata);
              const written = yield* run(created, "cat from-worker.txt");
              expect(written).toEqual({ exitCode: 0, stdout: "written by the worker" });
              const box = yield* observe(boxId);
              expect(box).toBeDefined();
            }),
          );
          const closed = yield* get<{ listed: string[] }>(`/create/close?sandbox=${created}`);
          expect(closed.listed).toEqual([]);
          if (Exit.isFailure(checked)) return yield* Effect.failCause(checked.cause);

          const gone = yield* observe(created).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (instance) => instance === undefined,
              times: 15,
            }),
          );
          expect(gone).toBeUndefined();
          const box = yield* observe(boxId);
          expect(box).toBeDefined();
        }).pipe(Effect.ensuring(deleteCreated)),
        { timeout: 120_000, exclusive: INSTANCES },
      );
    });
  },
);
