import type { Credentials } from "@distilled.cloud/namespacelabs";
import { createIngress } from "@distilled.cloud/namespacelabs/unstable/compute";
import {
  runCommand,
  runCommandSync,
} from "@distilled.cloud/namespacelabs/unstable/compute_command";
import * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Sandbox from "alchemy/Sandbox";
import {
  SandboxExecTimedOut,
  SandboxFileError,
  SandboxProcessNotFound,
  SandboxSpawnError,
} from "alchemy/SandboxAgentClient";
import { base64ToBytes, bytesToBase64 } from "alchemy/Util/base64";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  DevboxIngressMissing,
  DevboxNotRunning,
  DevboxShapeUnsupported,
  type DevboxHandle,
  type DevboxHandleError,
  type DevboxPort,
  type DevboxSnapshotInfo,
} from "../DevboxClient.ts";
import { readHostSecrets, type Authorize, type HostSecrets } from "./DevboxAccess.ts";
import {
  execCommand,
  followCommand,
  isDevboxOs,
  killCommand,
  listCommand,
  makeDirCommand,
  openTerminalCommand,
  PAYLOAD_PER_CALL,
  pingCommand,
  readFileCommand,
  removeCommand,
  replyOf,
  resizeCommand,
  startCommand,
  statCommand,
  statusCommand,
  touchCommand,
  typeCommand,
  unfollowCommand,
  uploadCommand,
  writeCommand,
  writeFileCommand,
  type DevboxCommand,
  type DevboxOs,
  type FollowTarget,
  type Payload,
  type Reply,
} from "./DevboxShell.ts";

interface Connection {
  readonly instanceId: string;
  readonly os: DevboxOs;
  readonly ports: ReadonlyMap<number, string>;
}

/**
 * What one binding instance keeps across requests, as plain data: each
 * devbox's running instance and OS, and when the handle last held its
 * keep-alive marker.
 */
export interface DevboxSession {
  readonly authorize: Authorize;
  readonly connections: Ref.Ref<ReadonlyMap<string, Connection>>;
  readonly touched: Ref.Ref<ReadonlyMap<string, number>>;
}

export const makeSession = (authorize: Authorize) =>
  Effect.gen(function* () {
    return {
      authorize,
      connections: yield* Ref.make<ReadonlyMap<string, Connection>>(new Map()),
      touched: yield* Ref.make<ReadonlyMap<string, number>>(new Map()),
    } satisfies DevboxSession;
  });

export const dropConnection = (session: DevboxSession, devbox: string) =>
  Ref.update(session.connections, (current) => {
    const next = new Map(current);
    next.delete(devbox);
    return next;
  });

const TOUCH_EVERY_MILLIS = 30_000;

const execute = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.HttpClient.pipe(
    Effect.flatMap((client) => client.execute(request)),
    Effect.provide(FetchHttpClient.layer),
  );

const ingressHeader = (secrets: HostSecrets) => `Bearer ${Redacted.value(secrets.ingressToken)}`;

const encoder = new TextEncoder();

const toBytes = (data: string | Uint8Array) =>
  typeof data === "string" ? encoder.encode(data) : data;

const decodeText = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const concatBytes = (parts: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const randomHex = (bytes: number) =>
  Effect.sync(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  );

const nonceOf = Effect.map(randomHex(16), (hex) => `alchemy-${hex}:`);

const ID = /^[pt]-[0-9a-f]{16}$/;

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const checkEnv = (env: Readonly<Record<string, string>> | undefined) => {
  const invalid = Object.keys(env ?? {}).filter((name) => !ENV_NAME.test(name));
  return invalid.length === 0
    ? Effect.void
    : Effect.fail(
        new SandboxSpawnError({
          message: `${invalid.join(", ")} cannot be environment variable names`,
        }),
      );
};

const unreadable = (stderr: Uint8Array) =>
  new SandboxSpawnError({
    message: `The devbox ended the command without a status: ${decodeText(stderr).slice(-2000)}`,
  });

const spawnFailure = (status: string) => new SandboxSpawnError({ message: status.slice(1) });

const unexpected = (status: string) =>
  new SandboxSpawnError({ message: `The devbox replied with an unknown status: ${status}` });

const fileFailure = (path: string, status: string) => {
  const space = status.indexOf(" ");
  const reason = space === -1 ? status.slice(1) : status.slice(1, space);
  const detail = space === -1 ? "" : status.slice(space + 1);
  return new SandboxFileError({ path, reason, message: `${path}: ${detail}` });
};

const exitCodeOf = (status: string) => {
  const code = Number(status.slice(1).trim());
  return status.startsWith("x") && Number.isInteger(code) ? code : undefined;
};

const parseEntries = (bytes: Uint8Array): Sandbox.FileEntry[] =>
  decodeText(bytes)
    .split("\0")
    .filter((record) => record.length > 0)
    .map((record) => {
      const [type = "", size = "", ...rest] = record.split("\t");
      const path = rest.join("\t");
      const kind: Sandbox.FileEntry["type"] =
        type === "file" || type === "directory" ? type : "other";
      return size === "" ? { path, type: kind } : { path, type: kind, size: Number(size) };
    });

/**
 * A devbox handle over Namespace's `CommandService.RunCommand`: every call
 * runs a script from `DevboxShell.ts` as the devbox user. `name` resolves the
 * devbox's name at runtime.
 */
export const makeHandle = (
  session: DevboxSession,
  name: Effect.Effect<string, never, RuntimeContext>,
): DevboxHandle => {
  const { authorize, connections, touched } = session;

  const drop = (devbox: string) => dropConnection(session, devbox);

  const store = (devbox: string, connection: Connection) =>
    Ref.update(connections, (current) => new Map(current).set(devbox, connection));

  const connect = Effect.fn(function* (devbox: string) {
    const fetched = yield* authorize(
      privateDevbox.fetch({ name: devbox, returnActivatedInstance: true }),
    );
    if (fetched.instanceId === "") return yield* new DevboxNotRunning({ devbox });
    const shape = fetched.devbox?.instanceShape;
    const os = shape?.os;
    if (!isDevboxOs(os)) {
      return yield* new DevboxShapeUnsupported({
        devbox,
        os: `${os}`,
        arch: `${shape?.machineArch}`,
      });
    }
    const connection: Connection = { instanceId: fetched.instanceId, os, ports: new Map() };
    yield* store(devbox, connection);
    return connection;
  });

  const connectionOf = Effect.fn(function* (devbox: string) {
    const cached = (yield* Ref.get(connections)).get(devbox);
    return cached ?? (yield* connect(devbox));
  });

  const reconnect = (devbox: string) => Effect.andThen(drop(devbox), connect(devbox));

  type Build = (os: DevboxOs, nonce: string) => DevboxCommand;

  const sync = Effect.fn(function* (devbox: string, build: Build) {
    const nonce = yield* nonceOf;
    const attempt = (connection: Connection) =>
      authorize(
        runCommandSync({ instanceId: connection.instanceId, ...build(connection.os, nonce) }),
      );
    const result = yield* attempt(yield* connectionOf(devbox)).pipe(
      Effect.catchTag(["InstanceNotFound", "InstanceDestroyed"], () =>
        Effect.flatMap(reconnect(devbox), attempt),
      ),
    );
    const stderr = base64ToBytes(result.stderr);
    const reply = replyOf(stderr, nonce);
    if (reply === undefined) return yield* unreadable(stderr);
    return { stdout: base64ToBytes(result.stdout), reply };
  });

  const stream = (devbox: string, build: Build) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const nonce = yield* nonceOf;
        const context = yield* authorize(Effect.context<Credentials | HttpClient.HttpClient>());
        const attempt = (connection: Connection) =>
          runCommand
            .stream({ instanceId: connection.instanceId, ...build(connection.os, nonce) })
            .pipe(Stream.provideContext(context));
        const connection = yield* connectionOf(devbox);
        return attempt(connection).pipe(
          Stream.catchTag(["InstanceNotFound", "InstanceDestroyed"], () =>
            Stream.unwrap(Effect.map(reconnect(devbox), attempt)),
          ),
          Stream.map((chunk) => ({ chunk, nonce })),
        );
      }),
    );

  const collect = Effect.fn(function* (devbox: string, build: Build) {
    const parts = yield* stream(devbox, build).pipe(Stream.runCollect);
    const nonce = parts[0]?.nonce ?? "";
    const stdout = concatBytes(
      parts.flatMap(({ chunk }) => (chunk.stream === "STDERR" ? [] : [base64ToBytes(chunk.data)])),
    );
    const stderr = concatBytes(
      parts.flatMap(({ chunk }) => (chunk.stream === "STDERR" ? [base64ToBytes(chunk.data)] : [])),
    );
    const reply = nonce === "" ? undefined : replyOf(stderr, nonce);
    if (reply === undefined) return yield* unreadable(stderr);
    return { stdout, reply };
  });

  const touch = Effect.fn(function* (devbox: string) {
    const { reply } = yield* sync(devbox, touchCommand);
    if (reply.status !== "ok") {
      return yield* new SandboxSpawnError({
        message: `The devbox's keep-alive marker could not be set: ${reply.status.slice(1)}`,
      });
    }
  });

  const keepAwake = Effect.fn(function* (devbox: string) {
    const now = yield* Clock.currentTimeMillis;
    const last = (yield* Ref.get(touched)).get(devbox);
    if (last !== undefined && now - last < TOUCH_EVERY_MILLIS) return;
    yield* Ref.update(touched, (current) => new Map(current).set(devbox, now));
    yield* touch(devbox).pipe(
      Effect.tapError(() =>
        Ref.update(touched, (current) => {
          const next = new Map(current);
          next.delete(devbox);
          return next;
        }),
      ),
    );
  });

  const member = <A, E, R>(use: (devbox: string) => Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const devbox = yield* name;
      yield* keepAwake(devbox);
      return yield* use(devbox);
    });

  const keptAwake = (devbox: string) =>
    Duration.millis(TOUCH_EVERY_MILLIS).pipe(
      Effect.sleep,
      Effect.andThen(Effect.ignore(keepAwake(devbox))),
      Effect.repeat(Schedule.forever),
      Stream.fromEffect,
      Stream.drain,
    );

  const payloadOf = Effect.fn(function* (devbox: string, bytes: Uint8Array | undefined) {
    if (bytes === undefined) return { kind: "none" } satisfies Payload;
    const b64 = bytesToBase64(bytes);
    if (b64.length <= PAYLOAD_PER_CALL) return { kind: "inline", b64 } satisfies Payload;
    const id = `u-${yield* randomHex(8)}`;
    for (let at = 0; at < b64.length; at += PAYLOAD_PER_CALL) {
      const last = at + PAYLOAD_PER_CALL >= b64.length;
      const { reply } = yield* sync(devbox, (os, nonce) =>
        uploadCommand(os, nonce, id, b64.slice(at, at + PAYLOAD_PER_CALL), last),
      );
      if (reply.status !== "ok") return yield* unexpected(reply.status);
    }
    return { kind: "upload", id } satisfies Payload;
  });

  const processGone = (id: string) =>
    new SandboxProcessNotFound({ id, message: `No process or terminal "${id}" on this devbox.` });

  const lost = (id: string) =>
    new SandboxSpawnError({
      message: `The supervisor of "${id}" exited without recording how it ended.`,
    });

  const checkId = (id: string) => (ID.test(id) ? Effect.void : Effect.fail(processGone(id)));

  const okOrGone = (
    id: string,
    reply: Reply,
  ): Effect.Effect<void, SandboxProcessNotFound | SandboxSpawnError> =>
    reply.status === "ok"
      ? Effect.void
      : reply.status === "gone"
        ? Effect.fail(processGone(id))
        : reply.status.startsWith("s")
          ? Effect.fail(spawnFailure(reply.status))
          : Effect.fail(unexpected(reply.status));

  /**
   * A process's or terminal's output from its first byte: a follower streams
   * it until it exits or the follower's time is up, then a drain call returns
   * what the follower missed and says whether to follow again.
   */
  const followed = (devbox: string, id: string, target: FollowTarget) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const offsets = yield* Ref.make<readonly [number, number]>([0, 0]);
        const advance = (fd: "stdout" | "stderr", data: Uint8Array) =>
          Ref.update(offsets, ([out, err]): readonly [number, number] =>
            fd === "stdout" ? [out + data.length, err] : [out, err + data.length],
          );

        const follow = Effect.gen(function* () {
          const follower = yield* randomHex(8);
          const at = yield* Ref.get(offsets);
          const ended = yield* Ref.make(false);
          return stream(devbox, (os, nonce) => followCommand(os, nonce, target, follower, at)).pipe(
            Stream.filter(({ chunk }) => chunk.data.length > 0),
            Stream.map(({ chunk }) => ({
              fd: chunk.stream === "STDERR" ? ("stderr" as const) : ("stdout" as const),
              data: base64ToBytes(chunk.data),
            })),
            Stream.tap(({ fd, data }) => advance(fd, data)),
            Stream.onEnd(Ref.set(ended, true)),
            Stream.onExit(() =>
              Effect.flatMap(Ref.get(ended), (done) =>
                done
                  ? Effect.void
                  : sync(devbox, (os, nonce) => unfollowCommand(os, nonce, target, follower)).pipe(
                      Effect.timeout("10 seconds"),
                      Effect.ignore,
                    ),
              ),
            ),
          );
        });

        const drain = Effect.gen(function* () {
          const at = yield* Ref.get(offsets);
          const { stdout, reply } = yield* sync(devbox, (os, nonce) =>
            statusCommand(os, nonce, target, "drain", at),
          );
          const missed = [
            ...(stdout.length > 0 ? [{ fd: "stdout" as const, data: stdout }] : []),
            ...(reply.stderr.length > 0 ? [{ fd: "stderr" as const, data: reply.stderr }] : []),
          ];
          for (const piece of missed) yield* advance(piece.fd, piece.data);
          const head = Stream.fromIterable(missed);
          if (reply.status === "running") return Stream.concat(head, rounds());
          if (exitCodeOf(reply.status) !== undefined) return head;
          if (reply.status === "gone") return Stream.fail(processGone(id));
          if (reply.status === "lost") return Stream.fail(lost(id));
          return Stream.fail(unexpected(reply.status));
        });

        const rounds = (): Stream.Stream<
          Sandbox.ProcessOutput,
          DevboxHandleError,
          RuntimeContext
        > => Stream.concat(Stream.unwrap(follow), Stream.unwrap(drain));

        return rounds().pipe(Stream.merge(keptAwake(devbox), { haltStrategy: "left" }));
      }),
    );

  const waitFor = (
    devbox: string,
    id: string,
  ): Effect.Effect<{ readonly exitCode: number }, DevboxHandleError, RuntimeContext> =>
    Effect.gen(function* () {
      const { reply } = yield* sync(devbox, (os, nonce) =>
        statusCommand(os, nonce, `p/${id}`, "wait"),
      );
      const exitCode = exitCodeOf(reply.status);
      if (exitCode !== undefined) return { exitCode };
      if (reply.status === "running") return yield* waitFor(devbox, id);
      if (reply.status === "gone") return yield* processGone(id);
      if (reply.status === "lost") return yield* lost(id);
      return yield* unexpected(reply.status);
    });

  const writeIn = Effect.fn(function* (devbox: string, id: string, bytes: Uint8Array) {
    const b64 = bytesToBase64(bytes);
    for (let at = 0; at === 0 || at < b64.length; at += PAYLOAD_PER_CALL) {
      const { reply } = yield* sync(devbox, (os, nonce) =>
        writeCommand(os, nonce, id, b64.slice(at, at + PAYLOAD_PER_CALL)),
      );
      yield* okOrGone(id, reply);
    }
  });

  const processOf = (id: string): Sandbox.Process<DevboxHandleError> => ({
    id,
    output: Stream.unwrap(
      member((devbox) => Effect.as(checkId(id), followed(devbox, id, `p/${id}`))),
    ),
    write: (data) =>
      member((devbox) => Effect.andThen(checkId(id), writeIn(devbox, id, toBytes(data)))),
    kill: (signal) =>
      member((devbox) =>
        Effect.gen(function* () {
          yield* checkId(id);
          const { reply } = yield* sync(devbox, (os, nonce) =>
            killCommand(os, nonce, id, signal === "SIGKILL" ? "KILL" : "TERM"),
          );
          yield* okOrGone(id, reply);
        }),
      ),
    wait: member((devbox) =>
      Effect.andThen(
        checkId(id),
        Effect.raceFirst(
          waitFor(devbox, id),
          Effect.flatMap(Stream.runDrain(keptAwake(devbox)), () => Effect.never),
        ),
      ),
    ),
  });

  const file = <A>(
    path: string,
    reply: Reply,
    value: A,
  ): Effect.Effect<A, SandboxFileError | SandboxSpawnError> =>
    reply.status === "ok"
      ? Effect.succeed(value)
      : reply.status.startsWith("f")
        ? Effect.fail(fileFailure(path, reply.status))
        : Effect.fail(unexpected(reply.status));

  const readFile = (path: string) =>
    member((devbox) =>
      Effect.gen(function* () {
        const { stdout, reply } = yield* collect(devbox, (os, nonce) =>
          readFileCommand(os, nonce, path),
        );
        return yield* file(path, reply, stdout);
      }),
    );

  const ingressFor = Effect.fn(function* (
    devbox: string,
    instanceId: string,
    port: number,
    ingressName: string,
  ) {
    const { allocatedIngresses } = yield* authorize(
      createIngress({
        instanceId,
        ingresses: [{ name: ingressName, exportedPortBackend: { port } }],
      }),
    );
    const allocated = allocatedIngresses[0];
    if (allocated === undefined) {
      return yield* new DevboxIngressMissing({ devbox, instanceId, port });
    }
    return allocated.fqdn;
  });

  const portOf = (port: number) =>
    member((devbox) =>
      Effect.gen(function* () {
        const secrets = yield* readHostSecrets;
        const connection = yield* connectionOf(devbox);
        const known = connection.ports.get(port);
        const fqdn =
          known === undefined
            ? yield* ingressFor(devbox, connection.instanceId, port, `alchemy-port-${port}`)
            : known;
        if (known === undefined) {
          yield* store(devbox, { ...connection, ports: new Map(connection.ports).set(port, fqdn) });
        }
        const url = `https://${fqdn}`;
        return {
          port,
          url,
          fetch: Sandbox.portFetch<DevboxHandleError>(
            (request: HttpClientRequest.HttpClientRequest) => {
              const source = new URL(request.url, url);
              return execute(
                request.pipe(
                  HttpClientRequest.setUrl(`${url}${source.pathname}${source.search}`),
                  HttpClientRequest.removeHeader("host"),
                  HttpClientRequest.setHeader("x-nsc-ingress-auth", ingressHeader(secrets)),
                ),
              );
            },
          ),
        } satisfies DevboxPort;
      }),
    );

  const ping = () =>
    member((devbox) =>
      Effect.gen(function* () {
        const { reply } = yield* sync(devbox, pingCommand);
        if (reply.status !== "ok") return yield* unexpected(reply.status);
      }),
    );

  return {
    ping,
    exec: (command, options) =>
      member((devbox) =>
        Effect.gen(function* () {
          yield* checkEnv(options?.env);
          const stdin = yield* payloadOf(
            devbox,
            options?.stdin === undefined ? undefined : toBytes(options.stdin),
          );
          const timeoutMillis =
            options?.timeout === undefined
              ? undefined
              : Duration.toMillis(Duration.fromInputUnsafe(options.timeout));
          const { stdout, reply } = yield* sync(devbox, (os, nonce) =>
            execCommand(os, nonce, {
              command,
              cwd: options?.cwd,
              env: options?.env,
              timeoutMillis,
              stdin,
            }),
          );
          const exitCode = exitCodeOf(reply.status);
          if (exitCode !== undefined) {
            return { exitCode, stdout: decodeText(stdout), stderr: decodeText(reply.stderr) };
          }
          if (reply.status === "t" && timeoutMillis !== undefined) {
            return yield* new SandboxExecTimedOut({
              timeoutMs: timeoutMillis,
              message: `The command ran longer than ${timeoutMillis}ms and was killed.`,
            });
          }
          if (reply.status.startsWith("s")) return yield* spawnFailure(reply.status);
          return yield* unexpected(reply.status);
        }),
      ),
    start: (command, options) =>
      member((devbox) =>
        Effect.gen(function* () {
          yield* checkEnv(options?.env);
          const stdin = yield* payloadOf(
            devbox,
            options?.stdin === undefined ? undefined : toBytes(options.stdin),
          );
          const id = `p-${yield* randomHex(8)}`;
          const { reply } = yield* sync(devbox, (os, nonce) =>
            startCommand(os, nonce, id, { command, cwd: options?.cwd, env: options?.env, stdin }),
          );
          yield* okOrGone(id, reply);
          return processOf(id);
        }),
      ),
    attach: processOf,
    files: {
      read: readFile,
      readText: (path) => Effect.map(readFile(path), decodeText),
      write: (path, data) =>
        member((devbox) =>
          Effect.gen(function* () {
            const payload = yield* payloadOf(devbox, toBytes(data));
            const { reply } = yield* sync(devbox, (os, nonce) =>
              writeFileCommand(os, nonce, path, false, payload),
            );
            return yield* file(path, reply, undefined);
          }),
        ),
      list: (path) =>
        member((devbox) =>
          Effect.gen(function* () {
            const { stdout, reply } = yield* sync(devbox, (os, nonce) =>
              listCommand(os, nonce, path),
            );
            return yield* file(path, reply, parseEntries(stdout));
          }),
        ),
      stat: (path) =>
        member((devbox) =>
          Effect.gen(function* () {
            const { stdout, reply } = yield* sync(devbox, (os, nonce) =>
              statCommand(os, nonce, path),
            );
            const [entry] = parseEntries(stdout);
            if (reply.status === "ok" && entry === undefined) return yield* unreadable(stdout);
            return yield* file(path, reply, entry ?? { path, type: "other" as const });
          }),
        ),
      remove: (path) =>
        member((devbox) =>
          Effect.flatMap(
            sync(devbox, (os, nonce) => removeCommand(os, nonce, path)),
            ({ reply }) => file(path, reply, undefined),
          ),
        ),
      makeDir: (path) =>
        member((devbox) =>
          Effect.flatMap(
            sync(devbox, (os, nonce) => makeDirCommand(os, nonce, path)),
            ({ reply }) => file(path, reply, undefined),
          ),
        ),
    },
    pty: {
      open: (options) =>
        member((devbox) =>
          Effect.gen(function* () {
            yield* checkEnv(options.env);
            const id = `t-${yield* randomHex(8)}`;
            const { reply } = yield* sync(devbox, (os, nonce) =>
              openTerminalCommand(
                os,
                nonce,
                id,
                { cols: options.cols, rows: options.rows },
                { command: options.command, cwd: options.cwd, env: options.env },
              ),
            );
            yield* okOrGone(id, reply);
            return {
              id,
              output: Stream.unwrap(
                member((devbox) =>
                  Effect.succeed(
                    followed(devbox, id, `t/${id}`).pipe(Stream.map((piece) => piece.data)),
                  ),
                ),
              ),
              write: (data: string | Uint8Array) =>
                member((devbox) =>
                  Effect.gen(function* () {
                    const bytes = toBytes(data);
                    for (let at = 0; at === 0 || at < bytes.length; at += 16 * 1024) {
                      const { reply } = yield* sync(devbox, (os, nonce) =>
                        typeCommand(os, nonce, id, bytes.subarray(at, at + 16 * 1024)),
                      );
                      yield* okOrGone(id, reply);
                    }
                  }),
                ),
              resize: (size: { readonly cols: number; readonly rows: number }) =>
                member((devbox) =>
                  Effect.flatMap(
                    sync(devbox, (os, nonce) => resizeCommand(os, nonce, id, size)),
                    ({ reply }) => okOrGone(id, reply),
                  ),
                ),
            };
          }),
        ),
    },
    getTcpPort: portOf,
    state: () =>
      Effect.gen(function* () {
        const fetched = yield* authorize(
          privateDevbox.fetch({ name: yield* name, returnActivatedInstance: true }),
        );
        return fetched.instanceId === "" ? ("stopped" as const) : ("running" as const);
      }),
    stop: () =>
      Effect.gen(function* () {
        const devbox = yield* name;
        yield* drop(devbox);
        yield* authorize(privateDevbox.stop({ name: devbox }));
      }),
    activate: () =>
      Effect.gen(function* () {
        const devbox = yield* name;
        yield* authorize(privateDevbox.activate({ name: devbox, waitForReadiness: true })).pipe(
          Effect.retry({
            while: (error) => error._tag === "DevboxVolumeStillAttached",
            schedule: Schedule.spaced("3 seconds"),
            times: 20,
          }),
        );
        yield* drop(devbox);
        yield* ping();
      }),
    listSnapshots: () =>
      Effect.gen(function* () {
        const { snapshots } = yield* authorize(
          privateDevbox.listSnapshots({
            idOrName: yield* name,
            orderBy: "ORDER_BY_CREATED_AT_DESC",
          }),
        );
        return snapshots.map((snapshot): DevboxSnapshotInfo => ({
          id: snapshot.id,
          createdAt: snapshot.createdAt,
          completedSnapshotId: snapshot.completedSnapshot,
          usedBytes: Number(snapshot.usedBytes),
        }));
      }),
  };
};
