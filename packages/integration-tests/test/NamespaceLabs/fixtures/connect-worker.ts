import * as Cloudflare from "@alchemy.run/cloudflare";
import { ConnectDevbox } from "@alchemy.run/namespacelabs/ConnectDevbox";
import { ConnectDevboxHttp } from "@alchemy.run/namespacelabs/ConnectDevboxHttp";
import { CreateDevbox } from "@alchemy.run/namespacelabs/CreateDevbox";
import { CreateDevboxHttp } from "@alchemy.run/namespacelabs/CreateDevboxHttp";
import { Devbox } from "@alchemy.run/namespacelabs/Devbox";
import { DevboxBlueprint } from "@alchemy.run/namespacelabs/DevboxBlueprint";
import {
  authorizeWith,
  bindingKey,
  readSecret,
} from "@alchemy.run/namespacelabs/internal/DevboxAccess";
import * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  ConnectedBox,
  counted,
  ECHO_PORT,
  ECHO_SERVER,
  flipTag,
  namesFor,
  serve,
  sha256,
} from "./devbox-workers.ts";

export default class ConnectWorker extends Cloudflare.Worker<ConnectWorker>()(
  "ConnectWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const names = namesFor(yield* Stage);
    const box = yield* ConnectDevbox(yield* ConnectedBox);
    const connectKey = bindingKey("CONNECT_BindingsDevbox", "TOKEN");

    const collect = (output: Stream.Stream<Uint8Array, unknown, RuntimeContext>) =>
      Stream.runCollect(output).pipe(
        Effect.map((chunks) => chunks.map((chunk) => new TextDecoder().decode(chunk)).join("")),
      );

    const routes = (path: string) =>
      Effect.gen(function* () {
        const [, route, id] = path.split("/");
        if (route === "write-to" && id !== undefined) {
          const process = box.attach(id);
          yield* process.write("one\n");
          yield* process.write(new TextEncoder().encode("two\n"));
          const exit = yield* process.wait;
          const output = yield* collect(process.output.pipe(Stream.map((piece) => piece.data)));
          return { exitCode: exit.exitCode, output };
        }
        switch (path) {
          case "/start-reader": {
            const started = yield* Effect.scoped(
              box.start(["/bin/sh", "-c", 'read a; read b; echo "$b-$a"; echo err >&2; exit 9']),
            );
            return { id: started.id };
          }
          case "/exit-codes": {
            const shell = yield* box.exec("echo out; exit 42");
            const argv = yield* box.exec(["/bin/sh", "-c", "exit 3"]);
            const signalled = yield* box.exec("kill -TERM $$");
            return {
              shell: shell.exitCode,
              stdout: shell.stdout,
              argv: argv.exitCode,
              signalled: signalled.exitCode,
            };
          }
          case "/terminal": {
            const terminal = yield* box.pty.open({ cols: 80, rows: 24 });
            yield* terminal.write("echo hi-$((6*7)); stty size\n");
            yield* terminal.resize({ cols: 100, rows: 30 });
            yield* terminal.write("stty size; exit 5\n");
            const shell = yield* collect(terminal.output);
            const command = yield* box.pty.open({
              cols: 80,
              rows: 24,
              command: "echo first; sleep 1; echo second",
            });
            const early = yield* collect(command.output.pipe(Stream.take(1)));
            const again = yield* collect(command.output);
            return { shell, early, again };
          }
          case "/echo": {
            yield* box.activate();
            yield* Effect.scoped(box.start(["python3", "-c", ECHO_SERVER]));
            const port = yield* box.getTcpPort(ECHO_PORT);
            const response = yield* port.fetch(HttpClientRequest.get("/echo")).pipe(
              Effect.flatMap((res) =>
                res.status === 200 ? Effect.succeed(res) : Effect.fail(res.status),
              ),
              Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 }),
            );
            const control = yield* readSecret(connectKey);
            return {
              headers: yield* response.json,
              controlTokenSha256: yield* sha256(Redacted.value(control)),
            };
          }
          case "/warm": {
            yield* box.exec("true");
            const run = yield* counted(
              Effect.forEach(
                Array.from({ length: 20 }, (_, i) => i),
                (i) => box.exec(`echo ${i}`),
              ),
            );
            return {
              outputs: run.value.map((result) => result.stdout.trim()),
              devboxApiCalls: run.devboxApiCalls,
              commandCalls: run.commandCalls,
            };
          }
          case "/attach": {
            const started = yield* Effect.scoped(box.start(["/bin/sh", "-c", "sleep 2; exit 7"]));
            const exit = yield* box.attach(started.id).wait;
            return { exitCode: exit.exitCode };
          }
          case "/stop": {
            yield* box.stop();
            const stopped = yield* box.state();
            yield* box.activate();
            const ran = yield* box.exec("echo back");
            return { stopped, running: yield* box.state(), ran: ran.stdout.trim() };
          }
          case "/least-privilege": {
            const authorize = authorizeWith(connectKey);
            return {
              fetchOther: yield* flipTag(authorize(privateDevbox.fetch({ name: names.created }))),
              stopOther: yield* flipTag(authorize(privateDevbox.stop({ name: names.created }))),
              expireOwn: yield* flipTag(authorize(privateDevbox.expire({ name: names.connected }))),
              fetchOwn: yield* flipTag(authorize(privateDevbox.fetch({ name: names.connected }))),
            };
          }
        }
        return yield* Effect.die(`unknown route ${path}`);
      });

    return { fetch: serve(routes) };
  }).pipe(Effect.provide(ConnectDevboxHttp)),
) {}
