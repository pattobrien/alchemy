import * as Agent37 from "@alchemy.run/agent37";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  binaryPayload,
  BindingsBox,
  CREATED_NAME,
  ECHO_PORT,
  ECHO_SERVER,
  largePayload,
  REDIRECT_PORT,
  STDERR_LINES,
  STDOUT_LINES,
} from "./resources.ts";

const tagOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onFailure: (error) => error._tag, onSuccess: () => "succeeded" });

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

const collect = (
  output: Stream.Stream<Agent37.ProcessOutput, Agent37.Agent37Error, RuntimeContext>,
) =>
  Effect.map(Stream.runCollect(output), (chunks) => {
    const text = (fd: "stdout" | "stderr") => {
      const decode = new TextDecoder();
      return (
        chunks
          .filter((chunk) => chunk.fd === fd)
          .map((chunk) => decode.decode(chunk.data, { stream: true }))
          .join("") + decode.decode()
      );
    };
    return { chunks: chunks.length, stdout: text("stdout"), stderr: text("stderr") };
  });

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `${i + 1}\n`).join("");

const BindingsLive = Layer.mergeAll(Agent37.ConnectSandboxHttp, Agent37.CreateSandboxHttp);

export default class Agent37BindingsWorker extends Cloudflare.Worker<Agent37BindingsWorker>()(
  "Agent37BindingsWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const box = yield* Agent37.ConnectSandbox(BindingsBox);
    const sandboxes = yield* Agent37.CreateSandbox(
      Agent37.Template.lookup({ name: "agent37-base" }),
    );

    const routes: Record<
      string,
      (query: URLSearchParams) => Effect.Effect<unknown, unknown, RuntimeContext>
    > = {
      "/connect/exec": () =>
        Effect.gen(function* () {
          return {
            sandboxId: yield* box.sandboxId,
            streams: yield* box.exec("echo out; echo err >&2"),
            failed: yield* box.exec("exit 3"),
            env: yield* box.exec('printf %s "$GREETING"', { env: { GREETING: "hi 'there'" } }),
            argv: yield* box.exec(["printf", "%s|%s", "it's", "two words"]),
            cwd: yield* box.exec("pwd", { cwd: "/tmp" }),
            stdin: yield* box.exec("cat", { stdin: "fed via stdin" }),
            timedOut: yield* tagOf(box.exec("sleep 5", { timeout: "1 second" })),
            marker: yield* box.exec("echo ran-by-worker > /tmp/bindings-exec-marker"),
            ignoresTerm: yield* tagOf(box.exec("trap '' TERM; sleep 30", { timeout: "1 second" })),
            badEnvName: yield* tagOf(box.exec("true", { env: { "A=B": "x" } })),
          };
        }),
      "/connect/files": () =>
        Effect.gen(function* () {
          const large = largePayload();
          const binary = binaryPayload();
          yield* box.files.write("/tmp/bindings/text.txt", "hello\nworld");
          yield* box.files.write("/tmp/bindings/large.bin", large);
          yield* box.files.write("/tmp/bindings/binary.bin", binary);
          yield* box.files.makeDir("/tmp/bindings/sub/deeper");
          const readLarge = yield* box.files.read("/tmp/bindings/large.bin");
          const readBinary = yield* box.files.read("/tmp/bindings/binary.bin");
          const listed = yield* box.files.list("/tmp/bindings");
          const stat = yield* box.files.stat("/tmp/bindings/text.txt");
          yield* box.files.write("/tmp/bindings/gone.txt", "bye");
          yield* box.files.remove("/tmp/bindings/gone.txt");
          return {
            text: yield* box.files.readText("/tmp/bindings/text.txt"),
            largeLength: readLarge.length,
            largeMatches: sameBytes(readLarge, large),
            binaryMatches: sameBytes(readBinary, binary),
            listed: listed.map((entry) => `${entry.type}:${entry.path}`).sort(),
            stat,
            removed: yield* tagOf(box.files.stat("/tmp/bindings/gone.txt")),
            missing: yield* tagOf(box.files.readText("/tmp/bindings/missing.txt")),
            dangling: yield* tagOf(
              Effect.andThen(
                box.exec("ln -sfn /tmp/bindings-nowhere /tmp/bindings-dangling"),
                box.files.readText("/tmp/bindings-dangling"),
              ),
            ),
          };
        }),
      "/connect/port": () =>
        Effect.gen(function* () {
          yield* box.files.write("/tmp/bindings/echo.py", ECHO_SERVER);
          const server = yield* box.start(["python3", "/tmp/bindings/echo.py", `${ECHO_PORT}`]);
          return yield* Effect.gen(function* () {
            const port = yield* box.getTcpPort(ECHO_PORT);
            const response = yield* port
              .fetch(
                HttpClientRequest.post("/echo/client?a=1&b=two").pipe(
                  HttpClientRequest.bodyText("client body", "text/plain"),
                ),
              )
              .pipe(
                Effect.flatMap((res) =>
                  res.status === 201 ? Effect.succeed(res) : Effect.fail(`status ${res.status}`),
                ),
                Effect.retry({ schedule: Schedule.spaced("1 second"), times: 15 }),
              );
            const echoed = yield* response.json;
            return { url: port.url, status: response.status, echoed, serverPid: server.processId };
          }).pipe(Effect.onError(() => Effect.ignore(server.kill())));
        }),
      "/connect/redirect": () =>
        Effect.gen(function* () {
          yield* box.files.write("/tmp/bindings/echo.py", ECHO_SERVER);
          const server = yield* box.start(["python3", "/tmp/bindings/echo.py", `${REDIRECT_PORT}`]);
          return yield* Effect.gen(function* () {
            const port = yield* box.getTcpPort(REDIRECT_PORT);
            const response = yield* port.fetch(HttpClientRequest.get("/redirect")).pipe(
              Effect.flatMap((res) =>
                res.status === 302 ? Effect.succeed(res) : Effect.fail(`status ${res.status}`),
              ),
              Effect.retry({ schedule: Schedule.spaced("1 second"), times: 15 }),
            );
            return {
              status: response.status,
              location: response.headers.location,
              serverPid: server.processId,
            };
          }).pipe(Effect.ensuring(Effect.ignore(server.kill())));
        }),
      "/connect/start/stream": () =>
        Effect.gen(function* () {
          const process = yield* box.start(
            "for i in 1 2 3 4 5; do echo line-$i; echo err-$i >&2; sleep 0.6; done; exit 7",
            { cwd: "/tmp", env: { GREETING: "unused" } },
          );
          const output = yield* collect(process.output);
          return { processId: process.processId, ...output, exit: yield* process.wait };
        }),
      "/connect/start/large": () =>
        Effect.gen(function* () {
          const process = yield* box.start(`seq 1 ${STDOUT_LINES}; seq 1 ${STDERR_LINES} >&2`);
          const output = yield* collect(process.output);
          return {
            chunks: output.chunks,
            stdoutLength: output.stdout.length,
            stderrLength: output.stderr.length,
            stdoutExact: output.stdout === numbered(STDOUT_LINES),
            stderrExact: output.stderr === numbered(STDERR_LINES),
            exit: yield* process.wait,
          };
        }),
      "/connect/start/kill": () =>
        Effect.gen(function* () {
          const notStarted = yield* tagOf(box.processes.attach(1));
          const process = yield* box.start("sleep 300 & sleep 300");
          const attached = yield* box.processes.attach(process.processId);
          const running = yield* box.exec(`kill -0 -${process.processId}`);
          yield* attached.kill();
          return {
            processId: process.processId,
            attachedId: attached.id,
            runningExit: running.exitCode,
            exit: yield* process.wait,
            output: yield* collect(process.output),
            killAgain: yield* tagOf(process.kill()),
            notStarted,
            reattached: yield* tagOf(box.processes.attach(process.processId)),
          };
        }),
      "/connect/lifecycle": () =>
        Effect.gen(function* () {
          yield* box.files.write("survivor.txt", "kept across stop");
          yield* box.stop();
          const stopped = (yield* box.describe()).status;
          const whileStopped = yield* tagOf(box.exec("true"));
          yield* box.resume();
          const resumed = (yield* box.describe()).status;
          const afterResume = yield* box.files.readText("survivor.txt");
          yield* box.sleep();
          const slept = (yield* box.describe()).status;
          const woke = yield* box.exec("cat survivor.txt");
          return { stopped, whileStopped, resumed, afterResume, slept, woke: woke.stdout };
        }),
      "/create/open": () =>
        Effect.gen(function* () {
          const boxId = yield* box.sandboxId;
          const created = yield* sandboxes.create({ name: CREATED_NAME });
          return yield* Effect.gen(function* () {
            const ran = yield* created.exec("whoami");
            yield* created.files.write("from-worker.txt", "written by the worker");
            const listed = yield* sandboxes.list();
            return {
              sandboxId: created.sandboxId,
              metadata: created.info.metadata,
              whoami: ran.stdout,
              listed: listed.map((instance) => instance.id),
              foreign: yield* tagOf(sandboxes.get(boxId)),
              foreignDelete: yield* tagOf(sandboxes.delete(boxId)),
            };
          }).pipe(Effect.onError(() => Effect.ignore(created.delete())));
        }),
      "/create/close": (query) =>
        Effect.gen(function* () {
          const sandboxId = query.get("sandbox") ?? "";
          yield* sandboxes.delete(sandboxId);
          yield* sandboxes.delete(sandboxId);
          return { listed: (yield* sandboxes.list()).map((instance) => instance.id) };
        }),
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const route = routes[url.pathname];
        if (route === undefined) return HttpServerResponse.text("not found", { status: 404 });
        return yield* route(url.searchParams).pipe(
          Effect.flatMap((body) => HttpServerResponse.json(body)),
          Effect.catchCause((cause) =>
            HttpServerResponse.json({ error: String(cause) }, { status: 500 }),
          ),
        );
      }),
    };
  }).pipe(Effect.provide(BindingsLive)),
) {}
