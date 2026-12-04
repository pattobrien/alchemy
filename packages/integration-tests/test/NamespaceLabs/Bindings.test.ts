import * as NodeCrypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { NamespaceLabsAuth } from "@alchemy.run/namespacelabs/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/namespacelabs/Credentials";
import { KEEP_ALIVE_MARKER } from "@alchemy.run/namespacelabs/internal/DevboxShell";
import { providers as namespaceLabsProviders } from "@alchemy.run/namespacelabs/Providers";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Credentials, resolveConfig } from "@distilled.cloud/namespacelabs";
import { runCommandSync } from "@distilled.cloud/namespacelabs/unstable/compute_command";
import { listRevokableTokens } from "@distilled.cloud/namespacelabs/unstable/iam_token";
import * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import * as Alchemy from "alchemy";
import { Stage } from "alchemy/Stage";
import { base64ToBytes } from "alchemy/Util/base64";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import ConnectWorker from "./fixtures/connect-worker.ts";
import CreateWorker from "./fixtures/create-worker.ts";
import { namesFor } from "./fixtures/devbox-workers.ts";

const providers = Layer.mergeAll(namespaceLabsProviders(), Cloudflare.providers());
const { test, deploy, destroy, afterAll } = Test.make({ providers });

const ConnectStack = Alchemy.Stack(
  "NamespaceLabsConnectDevbox",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* ConnectWorker;
    return { url: worker.url.as<string>(), stage: yield* Stage };
  }),
);

const CreateStack = Alchemy.Stack(
  "NamespaceLabsCreateDevbox",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* CreateWorker;
    return { url: worker.url.as<string>(), stage: yield* Stage };
  }),
);

const outOfBand = Effect.provide(fromAuthProvider().pipe(Layer.provide(NamespaceLabsAuth)));

const withToken = (token: string) =>
  Effect.provide(
    Layer.mergeAll(
      Layer.succeed(Credentials, Effect.succeed(resolveConfig({ token: Redacted.make(token) }))),
      FetchHttpClient.layer,
    ),
  );

class NotPropagated extends Data.TaggedError("NotPropagated")<{ status: number }> {}

const call = <S extends Schema.Top>(url: string, path: string, schema: S) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const res = yield* client.get(`${url}${path}`).pipe(
      Effect.flatMap((res) =>
        res.status === 404 || res.status === 503 || res.status === 522
          ? Effect.fail(new NotPropagated({ status: res.status }))
          : Effect.succeed(res),
      ),
      Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }),
    );
    const body = yield* res.json;
    yield* Effect.logInfo(
      `${path} -> ${res.status} ${path === "/echo" ? "(headers not logged)" : JSON.stringify(body)}`,
    );
    expect({ path, status: res.status, body }).toMatchObject({ path, status: 200 });
    return yield* Schema.decodeUnknownEffect(schema)(body);
  });

const live = {
  connect: undefined as { readonly url: string; readonly stage: string } | undefined,
  create: undefined as { readonly url: string; readonly stage: string } | undefined,
};

const connectUrl = Effect.suspend(() =>
  live.connect === undefined
    ? Effect.die("the Connect stack is not deployed")
    : Effect.succeed(live.connect.url),
);
const createUrl = Effect.suspend(() =>
  live.create === undefined
    ? Effect.die("the Create stack is not deployed")
    : Effect.succeed(live.create.url),
);
const names = Effect.suspend(() =>
  live.create === undefined
    ? Effect.die("no stage yet")
    : Effect.succeed(namesFor(live.create.stage)),
);

const ourLiveDevboxes = Effect.gen(function* () {
  const n = yield* names;
  const ours = [n.connected, n.created, n.fork, n.timedOut, n.interrupted];
  const devboxes = yield* Stream.runCollect(privateDevbox.list.items({}));
  return Array.from(devboxes)
    .filter((devbox) => ours.includes(devbox.name) && devbox.destroyedAt === undefined)
    .map((devbox) => devbox.name);
}).pipe(outOfBand);

const atMostOneBeforeCreate = Effect.gen(function* () {
  const alive = yield* ourLiveDevboxes;
  yield* Effect.logInfo(`devboxes of this suite alive before a create: ${JSON.stringify(alive)}`);
  expect(alive.length).toBeLessThanOrEqual(1);
});

const isGone = (name: string) =>
  privateDevbox.fetch({ name }).pipe(
    Effect.map((response) => (response.devbox?.destroyedAt === undefined ? "alive" : "destroyed")),
    Effect.catchTag("DevboxNotFound", (error) => Effect.succeed(error._tag)),
    outOfBand,
  );

const LINUX_TASKS_DIR = "/.namespace/tasks";

const keepAlive = (name: string) =>
  Effect.gen(function* () {
    const { instanceId } = yield* privateDevbox.fetch({ name, returnActivatedInstance: true });
    const result = yield* runCommandSync({
      instanceId,
      targetContainerName: "devbox",
      command: {
        command: [
          "/bin/sh",
          "-c",
          `NAMESPACE_DEVBOX_TASKS_DIR=${LINUX_TASKS_DIR} /.namespace/devbox/boxctl task list; echo ---; ps -eo args | grep -c 'task [c]lear-mark alchemy-sandbox' || true`,
        ],
      },
    });
    const [list = "", reapers = ""] = new TextDecoder()
      .decode(base64ToBytes(result.stdout))
      .split("---");
    return {
      marked: list.split("\n").some((line) => line.trim() === KEEP_ALIVE_MARKER),
      reapers: Number(reapers.trim()),
    };
  }).pipe(outOfBand);

const Named = Schema.Struct({ devboxId: Schema.String, name: Schema.String });
const Owner = Schema.Struct({ ownerId: Schema.String, otherOwnerId: Schema.String });
const SecondBinding = Schema.Struct({
  getOther: Schema.String,
  expireOther: Schema.String,
  listed: Schema.Array(Schema.String),
  listedByLabel: Schema.Array(Schema.String),
});
const Attached = Schema.Struct({ exitCode: Schema.Number });
const ConnectStop = Schema.Struct({
  stopped: Schema.String,
  running: Schema.String,
  ran: Schema.String,
});
const Tagged = Schema.Struct({ error: Schema.String });
const Concurrent = Schema.Struct({ users: Schema.Array(Schema.String) });
const Exec = Schema.Struct({ stdout: Schema.String });
const Started = Schema.Struct({ id: Schema.String });
const Written = Schema.Struct({ exitCode: Schema.Number, output: Schema.String });
const ExitCodes = Schema.Struct({
  shell: Schema.Number,
  stdout: Schema.String,
  argv: Schema.Number,
  signalled: Schema.Number,
});
const Terminal = Schema.Struct({
  shell: Schema.String,
  early: Schema.String,
  again: Schema.String,
});
const Echo = Schema.Struct({
  headers: Schema.Record(Schema.String, Schema.String),
  controlTokenSha256: Schema.String,
});
const Warm = Schema.Struct({
  outputs: Schema.Array(Schema.String),
  devboxApiCalls: Schema.Number,
  commandCalls: Schema.Number,
});
const LeastPrivilege = Schema.Struct({
  fetchOther: Schema.String,
  stopOther: Schema.String,
  expireOwn: Schema.String,
  fetchOwn: Schema.String,
});
const Scoping = Schema.Struct({
  getForeign: Schema.String,
  expireForeign: Schema.String,
  listed: Schema.Array(Schema.String),
  missing: Schema.Boolean,
});
const Lifecycle = Schema.Struct({
  wrote: Schema.String,
  stopped: Schema.String,
  running: Schema.String,
  read: Schema.String,
});
const Stopped = Schema.Struct({ state: Schema.String });
const Fork = Schema.Struct({ name: Schema.String, read: Schema.String, exitCode: Schema.Number });
const Expired = Schema.Struct({ expired: Schema.String });

const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const devboxes = { exclusive: "namespacelabs:devboxes", timeout: 50_000 } as const;

describe.sequential(
  "NamespaceLabs devbox bindings",
  { tags: ["live", "provider:namespacelabs", "provider:cloudflare"] },
  () => {
    afterAll(destroy(ConnectStack));
    afterAll(destroy(CreateStack));

    test(
      "deploy: both workers, the blueprint carries a restricted workload token and no service",
      Effect.gen(function* () {
        live.create = yield* deploy(CreateStack);
        const n = yield* names;
        expect(yield* ourLiveDevboxes).toEqual([]);
        live.connect = yield* deploy(ConnectStack);
        const blueprint = yield* privateDevbox
          .fetchBlueprint({ name: n.blueprint })
          .pipe(outOfBand);
        expect(blueprint.blueprint?.spec?.services ?? []).toEqual([]);
        expect(blueprint.blueprint?.spec?.workloadToken?.accessLevel).toBe(
          "ACCESS_LEVEL_RESTRICTED",
        );
        expect(yield* ourLiveDevboxes).toEqual([n.connected]);
      }),
      devboxes,
    );

    test(
      "owner id: the same across requests, different for a second binding on the host",
      Effect.gen(function* () {
        const url = yield* createUrl;
        const first = yield* call(url, "/owner", Owner);
        const second = yield* call(url, "/owner", Owner);
        expect(first.ownerId).toMatch(/^[0-9a-f]{12}$/);
        expect(second.ownerId).toBe(first.ownerId);
        expect(first.otherOwnerId).toMatch(/^[0-9a-f]{12}$/);
        expect(first.otherOwnerId).not.toBe(first.ownerId);
      }),
    );

    test(
      "create: a fork before any stop is DevboxSnapshotMissing, five concurrent first calls run as devbox",
      Effect.gen(function* () {
        const url = yield* createUrl;
        const n = yield* names;
        yield* atMostOneBeforeCreate;
        const created = yield* call(url, "/create", Named);
        expect(created.name).toBe(n.created);
        const fork = yield* call(url, "/fork-before-stop", Tagged);
        expect(fork.error).toBe("DevboxSnapshotMissing");
        expect(yield* isGone(n.fork)).not.toBe("alive");
        const concurrent = yield* call(url, "/concurrent", Concurrent);
        expect(concurrent.users).toEqual(Array.from({ length: 5 }, () => "devbox"));
        const exec = yield* call(url, "/exec", Exec);
        expect(exec).toEqual({ stdout: "ran" });
      }),
      devboxes,
    );

    test(
      "credentials: the devbox receives only the ingress token, which cannot reach the control plane",
      Effect.gen(function* () {
        const echo = yield* call(yield* connectUrl, "/echo", Echo);
        const ingress = echo.headers["x-nsc-ingress-auth"];
        expect(ingress).toMatch(/^Bearer nsrt_/);
        const token = ingress.slice("Bearer ".length);
        const received = Object.values(echo.headers).flatMap((value) => [
          value,
          ...value.split(/[\s,;=]+/),
        ]);
        expect(received.map(sha256)).not.toContain(echo.controlTokenSha256);
        const n = yield* names;
        const tagOf = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
          Effect.match(effect, { onFailure: (error) => error._tag, onSuccess: () => "succeeded" });
        const listed = yield* tagOf(privateDevbox.list({})).pipe(withToken(token));
        const fetched = yield* tagOf(privateDevbox.fetch({ name: n.connected })).pipe(
          withToken(token),
        );
        const { instanceId } = yield* privateDevbox
          .fetch({ name: n.connected, returnActivatedInstance: true })
          .pipe(outOfBand);
        const ran = yield* tagOf(
          runCommandSync({ instanceId, command: { command: ["true"] } }),
        ).pipe(withToken(token));
        yield* Effect.logInfo(
          `ingress token: list ${listed}, fetch ${fetched}, runCommandSync ${ran}`,
        );
        expect({ listed, fetched, ran }).toEqual({
          listed: "PermissionDenied",
          fetched: "PermissionDenied",
          ran: "PermissionDenied",
        });
      }),
      { timeout: 30_000 },
    );

    test(
      "warm connection: 20 execs make 20 command calls and no other Namespace API call",
      Effect.gen(function* () {
        const warm = yield* call(yield* connectUrl, "/warm", Warm);
        expect(warm.outputs).toEqual(Array.from({ length: 20 }, (_, i) => `${i}`));
        expect(warm.devboxApiCalls).toBe(0);
        expect(warm.commandCalls).toBe(20);
      }),
    );

    test(
      "exit codes: exec reports the exact non-zero exit code on Linux, and 128 + signal",
      Effect.gen(function* () {
        expect(yield* call(yield* connectUrl, "/exit-codes", ExitCodes)).toEqual({
          shell: 42,
          stdout: "out\n",
          argv: 3,
          signalled: 143,
        });
      }),
    );

    test(
      "stdin: a second request re-attaches a running process, streams its stdin, and reads its output and exit code",
      Effect.gen(function* () {
        const url = yield* connectUrl;
        const started = yield* call(url, "/start-reader", Started);
        expect(started.id).toMatch(/^p-[0-9a-f]{16}$/);
        expect(yield* call(url, `/write-to/${started.id}`, Written)).toEqual({
          exitCode: 9,
          output: "two-one\nerr\n",
        });
      }),
    );

    test(
      "terminal: input, resize and exit code reach the shell; a terminal's output is subscribed again from the start",
      Effect.gen(function* () {
        const terminal = yield* call(yield* connectUrl, "/terminal", Terminal);
        expect(terminal.shell).toContain("hi-42");
        expect(terminal.shell).toContain("24 80");
        expect(terminal.shell).toContain("30 100");
        expect(terminal.early.length).toBeGreaterThan(0);
        expect(terminal.again.startsWith(terminal.early)).toBe(true);
        expect(terminal.again).toBe("first\r\nsecond\r\n");
      }),
    );

    test(
      "least privilege: the ConnectDevbox token cannot fetch or stop another devbox or expire its own",
      Effect.gen(function* () {
        const result = yield* call(yield* connectUrl, "/least-privilege", LeastPrivilege);
        expect(result).toEqual({
          fetchOther: "PermissionDenied",
          stopOther: "PermissionDenied",
          expireOwn: "PermissionDenied",
          fetchOwn: "succeeded",
        });
      }),
    );

    test(
      "scoping: a devbox this binding did not create is refused and not listed",
      Effect.gen(function* () {
        const n = yield* names;
        const result = yield* call(yield* createUrl, "/scoping", Scoping);
        expect(result).toEqual({
          getForeign: "NamespaceLabs.DevboxNotOwned",
          expireForeign: "NamespaceLabs.DevboxNotOwned",
          listed: [n.created],
          missing: true,
        });
        expect(yield* isGone(n.connected)).toBe("alive");
      }),
    );

    test(
      "scoping by binding: a second CreateDevbox on the same host neither sees nor expires the first one's devbox",
      Effect.gen(function* () {
        const n = yield* names;
        const result = yield* call(yield* createUrl, "/second-binding", SecondBinding);
        expect(result).toEqual({
          getOther: "NamespaceLabs.DevboxNotOwned",
          expireOther: "NamespaceLabs.DevboxNotOwned",
          listed: [],
          listedByLabel: [],
        });
        expect(yield* isGone(n.created)).toBe("alive");
      }),
    );

    test(
      "attach: a process started earlier is re-attached by id and reports its exit code",
      Effect.gen(function* () {
        expect(yield* call(yield* connectUrl, "/attach", Attached)).toEqual({ exitCode: 7 });
      }),
    );

    test(
      "connected stop: the ConnectDevbox handle stops, activates and execs again",
      Effect.gen(function* () {
        const result = yield* call(yield* connectUrl, "/stop", ConnectStop);
        expect(result).toEqual({ stopped: "stopped", running: "running", ran: "back" });
      }),
      { timeout: 50_000 },
    );

    test(
      "destroying the Connect stack removes its devbox",
      Effect.gen(function* () {
        const n = yield* names;
        yield* destroy(ConnectStack);
        live.connect = undefined;
        expect(yield* isGone(n.connected)).not.toBe("alive");
      }),
      devboxes,
    );

    test(
      "keep-alive: the marker is held after an exec and cleared with its reaper once the hold passes",
      Effect.gen(function* () {
        const n = yield* names;
        expect(yield* call(yield* createUrl, "/exec", Exec)).toEqual({ stdout: "ran" });
        const held = yield* keepAlive(n.created);
        expect(held).toEqual({ marked: true, reapers: 1 });
        expect(yield* call(yield* createUrl, "/hold-elapsed", Exec)).toEqual({ stdout: "forced" });
        const released = yield* keepAlive(n.created).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (state) => !state.marked && state.reapers === 0,
            times: 4,
          }),
        );
        expect(released).toEqual({ marked: false, reapers: 0 });
      }),
      { timeout: 30_000 },
    );

    test(
      "lifecycle: stop, then the same handle execs again after activate",
      Effect.gen(function* () {
        const result = yield* call(yield* createUrl, "/lifecycle", Lifecycle);
        expect(result).toEqual({
          wrote: "wrote",
          stopped: "stopped",
          running: "running",
          read: "kept",
        });
      }),
      devboxes,
    );

    test(
      "leak safety: a create interrupted mid-start leaves no devbox",
      Effect.gen(function* () {
        const n = yield* names;
        yield* atMostOneBeforeCreate;
        const result = yield* call(yield* createUrl, "/interrupt", Tagged);
        expect(result.error).toBe("TimeoutError");
        const state = yield* isGone(n.interrupted).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("2 seconds"),
            until: (state) => state !== "alive",
            times: 5,
          }),
        );
        expect(state).not.toBe("alive");
      }),
      devboxes,
    );

    test(
      "fork: after a stop the fork answers exec with the source's files",
      Effect.gen(function* () {
        const url = yield* createUrl;
        const n = yield* names;
        expect((yield* call(url, "/stop", Stopped)).state).toBe("stopped");
        yield* atMostOneBeforeCreate;
        const fork = yield* call(url, "/fork", Fork);
        expect(fork).toEqual({ name: n.fork, read: "kept", exitCode: 0 });
        expect(yield* isGone(n.fork)).not.toBe("alive");
      }),
      devboxes,
    );

    test(
      "leak safety: a create whose start times out leaves no devbox",
      Effect.gen(function* () {
        const n = yield* names;
        yield* atMostOneBeforeCreate;
        const result = yield* call(yield* createUrl, "/timeout", Tagged);
        expect(result.error).toBe("NamespaceLabs.DevboxStartTimedOut");
        expect(yield* isGone(n.timedOut)).not.toBe("alive");
      }),
      devboxes,
    );

    test(
      "expire: the handle's devbox is DevboxNotFound or destroyed through distilled",
      Effect.gen(function* () {
        const n = yield* names;
        const result = yield* call(yield* createUrl, "/expire", Expired);
        expect(result.expired).toBe(n.created);
        const state = yield* isGone(n.created);
        yield* Effect.logInfo(`after expire: ${state}`);
        expect(state).not.toBe("alive");
      }),
      devboxes,
    );

    test(
      "destroy: no devbox, token or blueprint of the stack is left",
      Effect.gen(function* () {
        const url = yield* createUrl;
        const n = yield* names;
        yield* atMostOneBeforeCreate;
        yield* call(url, "/create", Named);
        yield* destroy(CreateStack);
        live.create = undefined;
        yield* Effect.gen(function* () {
          const devboxes = yield* Stream.runCollect(privateDevbox.list.items({}));
          const ours = Array.from(devboxes).filter(
            (devbox) =>
              [n.connected, n.created, n.fork, n.timedOut, n.interrupted].includes(devbox.name) &&
              devbox.destroyedAt === undefined,
          );
          yield* Effect.logInfo(
            `devboxes of this suite left: ${JSON.stringify(ours.map((d) => d.name))}`,
          );
          expect(ours).toEqual([]);
          const blueprints = yield* Stream.runCollect(privateDevbox.listBlueprints.items({}));
          expect(
            Array.from(blueprints).filter((blueprint) => blueprint.spec?.name === n.blueprint),
          ).toEqual([]);
          const tokens = yield* Stream.runCollect(listRevokableTokens.items({}));
          const active = Array.from(tokens).filter(
            (token) =>
              token.state === "ACTIVE" &&
              (token.description?.startsWith("alchemy CreateWorker ") ||
                token.description?.startsWith("alchemy ConnectWorker ")),
          );
          yield* Effect.logInfo(`active tokens of this suite left: ${active.length}`);
          expect(active).toEqual([]);
        }).pipe(outOfBand);
      }),
      devboxes,
    );
  },
);
