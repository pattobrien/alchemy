import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Limrun from "@alchemy.run/limrun";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { BindingBox } from "./resources.ts";

const PORT = 8765;

const decoder = new TextDecoder();

const BindingsLive = Layer.mergeAll(Limrun.CreateSandboxHttp, Limrun.ConnectSandboxHttp);

export default class LimrunWorker extends Cloudflare.Worker<LimrunWorker>()(
  "LimrunWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const sandboxes = yield* Limrun.CreateSandbox();
    const box = yield* Limrun.ConnectSandbox(BindingBox);

    const sandboxRoute = (query: URLSearchParams) =>
      Effect.gen(function* () {
        const task = query.get("task") ?? "none";
        const sandbox = yield* Effect.acquireRelease(
          sandboxes.create({
            labels: { task },
            inactivityTimeout: "2 minutes",
            hardTimeout: "10 minutes",
          }),
          (sandbox) => Effect.ignore(sandbox.delete()),
        );
        const found = yield* sandboxes.list({ labels: { task }, state: "ready" }).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (all) => all.some((instance) => instance.metadata.id === sandbox.sandboxId),
            times: 10,
          }),
        );
        const info = yield* sandbox.describe();

        const ok = yield* sandbox.exec("echo out; echo err >&2");
        const failed = yield* sandbox.exec("exit 3");
        const argv = yield* sandbox.exec(["printf", "%s|%s", "it's", "two words"]);
        const fed = yield* sandbox.exec("cat", { stdin: "fed via stdin" });
        const bigStdin = yield* sandbox.exec("wc -c", { stdin: "x".repeat(400_000) });
        const withEnv = yield* sandbox.exec('echo "$GREETING"', {
          env: { GREETING: "hi 'there'" },
        });
        const inTmp = yield* sandbox.exec("pwd", { cwd: "/tmp" });
        const timedOut = yield* sandbox.exec("sleep 30", { timeout: "2 seconds" });

        const streamedProcess = yield* sandbox.start(
          "echo line1; echo oops >&2; echo line2; exit 4",
        );
        const chunks = yield* Stream.runCollect(streamedProcess.output);
        const waited = yield* streamedProcess.wait;
        const write = yield* streamedProcess.write("x").pipe(
          Effect.flip,
          Effect.map((error) => error._tag),
        );
        const sleeper = yield* sandbox.start("sleep 60");
        yield* sleeper.kill();
        const attached = yield* sandbox.processes.attach(sleeper.id);
        const killed = yield* attached.wait;

        yield* sandbox.files.makeDir("/tmp/files/sub");
        yield* sandbox.files.write("/tmp/files/sub/a.txt", "hello");
        yield* sandbox.files.write("/tmp/files/b.bin", new Uint8Array([0, 1, 2, 255]));
        const read = yield* sandbox.files.readText("/tmp/files/sub/a.txt");
        const bytes = yield* sandbox.files.read("/tmp/files/b.bin");
        const listed = yield* sandbox.files.list("/tmp/files");
        const stat = yield* sandbox.files.stat("/tmp/files/sub/a.txt");
        const statDir = yield* sandbox.files.stat("/tmp/files/sub");
        yield* sandbox.files.remove("/tmp/files/sub/a.txt");
        const removed = yield* sandbox.files.stat("/tmp/files/sub/a.txt").pipe(
          Effect.flip,
          Effect.map((error) => error._tag),
        );
        const missing = yield* sandbox.files.readText("/tmp/nope.txt").pipe(
          Effect.flip,
          Effect.map((error) => error._tag),
        );
        yield* sandbox.files.makeDir("~/work dir");
        yield* sandbox.files.makeDir("-dashed");
        const homeDir = yield* sandbox.files.stat("/Users/limrun/work dir");
        const dashDir = yield* sandbox.files.stat("/Users/limrun/-dashed");
        const root = yield* sandbox.files.stat("/");

        return {
          sandboxId: sandbox.sandboxId,
          labels: info.metadata.labels,
          foundIds: found.map((instance) => instance.metadata.id),
          ok: { stdout: ok.stdout, stderr: ok.stderr, exitCode: ok.exitCode },
          failedExitCode: failed.exitCode,
          argv: argv.stdout,
          fed: fed.stdout,
          bigStdin: bigStdin.stdout.trim(),
          withEnv: withEnv.stdout,
          inTmp: inTmp.stdout,
          timedOutExitCode: timedOut.exitCode,
          streamed: {
            stdout: chunks
              .filter((chunk) => chunk.fd === "stdout")
              .map((chunk) => decoder.decode(chunk.data))
              .join(""),
            stderr: chunks
              .filter((chunk) => chunk.fd === "stderr")
              .map((chunk) => decoder.decode(chunk.data))
              .join(""),
            exitCode: waited.exitCode,
          },
          write,
          killedExitCode: killed.exitCode,
          read,
          bytes: Array.from(bytes),
          listed: listed.map((entry) => `${entry.path}:${entry.type}`),
          stat,
          statDirType: statDir.type,
          removed,
          missing,
          madeDirs: [homeDir.type, dashDir.type, root.type],
        };
      });

    const snapshotRoute = (query: URLSearchParams) =>
      Effect.gen(function* () {
        const key = query.get("key") ?? "none";
        const name = query.get("name") ?? "none";
        const lifetime = { inactivityTimeout: "2 minutes", hardTimeout: "10 minutes" } as const;
        const readOnly = yield* sandboxes
          .create({
            ...lifetime,
            role: { permissions: [`asset:name/${key}:read`] },
            snapshot: { key },
          })
          .pipe(
            Effect.flip,
            Effect.map((error) => error._tag),
          );
        const sandbox = yield* sandboxes.create({
          ...lifetime,
          name,
          role: {
            permissions: ["read", "create", "upload", "update"].map(
              (verb) => `asset:name/${key}:${verb}`,
            ),
          },
          snapshot: { key },
        });
        return { sandboxId: sandbox.sandboxId, readOnly };
      });

    const snapshotEndRoute = (query: URLSearchParams) =>
      Effect.gen(function* () {
        const id = query.get("id") ?? "none";
        yield* sandboxes.delete(id);
        const save = yield* sandboxes.waitUntilSaved(id);
        return { phase: save?.phase ?? "none" };
      });

    const snapshotDeleteRoute = (query: URLSearchParams) =>
      Effect.gen(function* () {
        yield* sandboxes.deleteSnapshot(query.get("key") ?? "none");
        return { deleted: "yes" };
      });

    const boxRoute = Effect.gen(function* () {
      yield* box.files.write("visits.txt", "1");
      const ran = yield* box.exec("cat visits.txt; echo; whoami");
      return { sandboxId: yield* box.sandboxId, stdout: ran.stdout };
    });

    const boxPortRoute = Effect.gen(function* () {
      yield* box.files.write(`/tmp/www/hello.txt`, "hello from the guest");
      const server = yield* box.start(`python3 -m http.server ${PORT} --bind 127.0.0.1`, {
        cwd: "/tmp/www",
        timeout: "2 minutes",
      });
      return yield* Effect.gen(function* () {
        const port = yield* box.getTcpPort(PORT);
        const reply = yield* Effect.scoped(
          Effect.flatMap(port.connect, (connection) =>
            connection.exchange(
              "GET /hello.txt HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
            ),
          ),
        ).pipe(
          Effect.retry({
            while: (error) => error._tag === "GuestPortRefused",
            schedule: Schedule.spaced("1 second"),
            times: 15,
          }),
        );
        const text = decoder.decode(reply);
        const fetched = yield* port.fetch(HttpClientRequest.get("/hello.txt")).pipe(
          Effect.flip,
          Effect.map((error) => error._tag),
        );
        return {
          status: text.split("\r\n")[0],
          body: text.slice(text.indexOf("\r\n\r\n") + 4),
          fetched,
        };
      }).pipe(Effect.ensuring(Effect.ignore(server.kill())));
    });

    const respond = <A, E, R>(route: Effect.Effect<A, E, R>) =>
      route.pipe(
        Effect.scoped,
        Effect.flatMap((body) => HttpServerResponse.json(body)),
        Effect.catchCause((cause) =>
          HttpServerResponse.json({ error: String(cause) }, { status: 500 }),
        ),
      );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        switch (url.pathname) {
          case "/health":
            return HttpServerResponse.text("ok");
          case "/sandbox":
            return yield* respond(sandboxRoute(url.searchParams));
          case "/sandbox/snapshot":
            return yield* respond(snapshotRoute(url.searchParams));
          case "/sandbox/snapshot/end":
            return yield* respond(snapshotEndRoute(url.searchParams));
          case "/sandbox/snapshot/delete":
            return yield* respond(snapshotDeleteRoute(url.searchParams));
          case "/box":
            return yield* respond(boxRoute);
          case "/box/port":
            return yield* respond(boxPortRoute);
          default:
            return HttpServerResponse.text("not found", { status: 404 });
        }
      }),
    };
  }).pipe(Effect.provide(BindingsLive)),
) {}
