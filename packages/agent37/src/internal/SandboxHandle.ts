/**
 * Builds sandbox handles over Agent37's Sandbox API. Agent37 has no file or
 * process API, so files go through `execInstance` as base64, in pieces that
 * keep every request under its 1 MB body cap and every answer under its
 * 512 KB output cap. A background command writes its output to files that
 * `execInstance` reads back the same way.
 */
import { Credentials } from "@distilled.cloud/agent37/Credentials";
import * as sandbox from "@distilled.cloud/agent37/sandbox";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Sandbox from "alchemy/Sandbox";
import { base64ToBytes, bytesToBase64 } from "alchemy/Util/base64";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Agent37Bindings from "../Agent37Bindings.ts";
import {
  type Agent37Sandbox,
  type Command,
  type ConnectedSandbox,
  type EntryInfo,
  ExecNoExitCode,
  ExecNoProcessId,
  type ExecOptions,
  type ExecResult,
  ExecTimedOut,
  type ForkOptions,
  type Port,
  type Process,
  type ProcessOutput,
  SandboxFileError,
  SandboxFileNotFound,
  SandboxLifecycleFailed,
  type SandboxOperations,
  SandboxProcessLost,
  type StartOptions,
} from "../SandboxClient.ts";
import { waitUntilSettled } from "./Settle.ts";

/** Base64 characters one request carries: half of Agent37's 1 MB body cap. */
export const WRITE_PIECE = 512 * 1024;

/** Bytes one read returns, as about 341 KB of base64 under the 512 KB output cap. */
export const READ_PIECE = 256 * 1024;

/** The exit code the file scripts give a missing path. */
const NOT_FOUND = 44;

/** The exit code `timeout` gives a command it killed. */
const TIMED_OUT = 124;

/** Where a background command keeps its output and exit code, one folder per process id. */
const PROCESSES = "/tmp/.alchemy-agent37/proc";

/** Bytes of each stream one poll returns: both as base64 stay under the 512 KB output cap. */
export const OUTPUT_PIECE = 128 * 1024;

/** How long `output` waits between polls while a command prints nothing. */
export const OUTPUT_IDLE = Duration.millis(500);

const SIGNALS = { SIGTERM: 15, SIGKILL: 9 } as const;

/** The distilled operations every handle calls, resolved once with the host's key. */
export const resolveSandboxOperations = Agent37Bindings.withCredentials(
  Effect.gen(function* () {
    return {
      execInstance: yield* sandbox.execInstance,
      getInstance: yield* sandbox.getInstance,
      listInstances: yield* sandbox.listInstances,
      createInstance: yield* sandbox.createInstance,
      deleteInstance: yield* sandbox.deleteInstance,
      startInstance: yield* sandbox.startInstance,
      stopInstance: yield* sandbox.stopInstance,
      sleepInstance: yield* sandbox.sleepInstance,
      restartInstance: yield* sandbox.restartInstance,
      forkInstance: yield* sandbox.forkInstance,
      snapshotInstance: yield* sandbox.snapshotInstance,
      getInstanceLogs: yield* sandbox.getInstanceLogs,
      getInstanceMetrics: yield* sandbox.getInstanceMetrics,
      listInstanceEvents: yield* sandbox.listInstanceEvents,
      createInstanceSignedUrl: yield* sandbox.createInstanceSignedUrl,
      createInstanceBackup: yield* sandbox.createInstanceBackup,
      listInstanceBackups: yield* sandbox.listInstanceBackups,
      restoreInstance: yield* sandbox.restoreInstance,
      credentials: yield* Credentials,
    };
  }),
);

export type SandboxOps = Effect.Success<typeof resolveSandboxOperations>;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

const toBytes = (data: string | Uint8Array) =>
  typeof data === "string" ? encoder.encode(data) : data;

/** POSIX single quotes: the value verbatim. */
const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

const randomHex = (bytes: number) =>
  Effect.sync(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  );

const ceilSeconds = (timeout: Duration.Input) =>
  Math.max(1, Math.ceil(Duration.toMillis(Duration.fromInputUnsafe(timeout)) / 1000));

/** `type\tsize\tpath`, NUL-terminated, for one path. */
const ENTRY = `entry() {
  if [ -L "$1" ]; then printf 'symlink\\t\\t%s\\0' "$1"
  elif [ -d "$1" ]; then printf 'directory\\t\\t%s\\0' "$1"
  elif [ -f "$1" ]; then printf 'file\\t%s\\t%s\\0' "$(wc -c < "$1" | tr -d ' ')" "$1"
  else printf 'other\\t\\t%s\\0' "$1"; fi
}
`;

const pathScript = (path: string, body: string) =>
  `p=${quote(path)}
[ -e "$p" ] || [ -L "$p" ] || { printf 'no such file or directory' >&2; exit ${NOT_FOUND}; }
${body}`;

const parseEntries = (stdout: string): EntryInfo[] =>
  stdout
    .split("\0")
    .filter((record) => record !== "")
    .map((record) => {
      const [type = "other", size = "", ...rest] = record.split("\t");
      return {
        path: rest.join("\t"),
        type: type === "file" || type === "directory" || type === "symlink" ? type : "other",
        ...(size === "" ? {} : { size: Number(size) }),
      };
    });

/** `exit`, `killed` (written by `kill`) or `running`; `lost` when none apply. */
const processStatus = (dir: string, pid: number) => `D=${dir}
if [ -f "$D/exit" ]; then s=$(cat "$D/exit")
elif kill -0 ${pid} 2>/dev/null; then s=running
elif [ -f "$D/killed" ]; then s=$(cat "$D/killed")
elif [ -f "$D/exit" ]; then s=$(cat "$D/exit")
else s=lost; fi
`;

/** The status, both sizes, then each stream's next piece from its offset as base64. */
const pollScript = (pid: number, offsets: { readonly stdout: number; readonly stderr: number }) =>
  `${processStatus(`${PROCESSES}/${pid}`, pid)}size() { if [ -f "$1" ]; then wc -c < "$1" | tr -d ' '; else echo 0; fi; }
piece() { if [ -f "$1" ]; then tail -c +$(($2 + 1)) "$1" | head -c ${OUTPUT_PIECE} | base64 | tr -d '\n'; fi; echo; }
printf '%s\n%s\n%s\n' "$s" "$(size "$D/out")" "$(size "$D/err")"
piece "$D/out" ${offsets.stdout}
piece "$D/err" ${offsets.stderr}`;

interface Poll {
  readonly status: number | "running" | "lost";
  readonly sizes: { readonly stdout: number; readonly stderr: number };
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
}

const parsePoll = (stdout: string): Poll => {
  const [status = "lost", out = "0", err = "0", outPiece = "", errPiece = ""] = stdout.split("\n");
  return {
    status: status === "running" || status === "lost" ? status : Number(status),
    sizes: { stdout: Number(out), stderr: Number(err) },
    stdout: base64ToBytes(outPiece),
    stderr: base64ToBytes(errPiece),
  };
};

const lifecycleTargets = {
  resume: "running",
  stop: "stopped",
  sleep: "sleeping",
  restart: "running",
} as const satisfies Record<string, sandbox.InstanceStatus>;

/**
 * The operations every handle shares. `sandboxIdOf` resolves the id (read
 * at runtime for a declared sandbox).
 */
const makeOperations = (
  ops: SandboxOps,
  sandboxIdOf: Effect.Effect<string, never, RuntimeContext>,
): SandboxOperations => {
  const onSandbox = <A, E>(call: (id: string) => Effect.Effect<A, E>) =>
    Effect.flatMap(sandboxIdOf, call);

  /** Runs a script; a resend after a lost answer returns the first run's result. */
  const run = (id: string, command: string) =>
    Effect.gen(function* () {
      const name = `alchemy-${yield* randomHex(16)}`;
      const response = yield* ops.execInstance({ id, command, name });
      if (response.exit_code === undefined) return yield* new ExecNoExitCode({ command });
      return {
        exitCode: response.exit_code,
        stdout: response.stdout ?? "",
        stderr: response.stderr ?? "",
        truncated: response.truncated ?? false,
      } satisfies ExecResult;
    });

  /**
   * Runs `script(decode)`, where `decode` is a shell command that writes
   * `bytes` to its stdout. Bytes past one request are staged under `/tmp`
   * one piece per request, and the last request decodes them.
   */
  const withBytes = (id: string, bytes: Uint8Array, script: (decode: string) => string) =>
    Effect.gen(function* () {
      const b64 = bytesToBase64(bytes);
      if (b64.length <= WRITE_PIECE) {
        return yield* run(id, script(`printf %s '${b64}' | base64 -d`));
      }
      const staged = `/tmp/.alchemy-agent37-${yield* randomHex(16)}`;
      const lastAt = (Math.ceil(b64.length / WRITE_PIECE) - 1) * WRITE_PIECE;
      for (let at = 0; at < lastAt; at += WRITE_PIECE) {
        const piece = yield* run(id, `printf %s '${b64.slice(at, at + WRITE_PIECE)}' >> ${staged}`);
        if (piece.exitCode !== 0) {
          return yield* new SandboxFileError({ path: staged, reason: piece.stderr.trim() });
        }
      }
      return yield* run(
        id,
        `trap 'rm -f ${staged}' EXIT
printf %s '${b64.slice(lastAt)}' >> ${staged} || exit $?
${script(`base64 -d < ${staged}`)}`,
      );
    });

  const fileResult = (
    path: string,
    result: ExecResult,
  ): Effect.Effect<string, SandboxFileNotFound | SandboxFileError> =>
    result.exitCode === 0
      ? Effect.succeed(result.stdout)
      : result.exitCode === NOT_FOUND
        ? Effect.fail(new SandboxFileNotFound({ path }))
        : Effect.fail(
            new SandboxFileError({
              path,
              reason: result.stderr.trim() || `exited with ${result.exitCode}`,
            }),
          );

  const fileCall = (path: string, body: string) =>
    onSandbox((id) => Effect.flatMap(run(id, pathScript(path, body)), (r) => fileResult(path, r)));

  const readPiece = (path: string, offset: number) =>
    fileCall(
      path,
      `[ -d "$p" ] && { printf 'is a directory' >&2; exit 45; }
[ -r "$p" ] || { printf 'permission denied' >&2; exit 46; }
wc -c < "$p" | tr -d ' \\n'; echo
tail -c +${offset + 1} -- "$p" | head -c ${READ_PIECE} | base64 | tr -d '\\n'`,
    ).pipe(
      Effect.map((stdout) => {
        const newline = stdout.indexOf("\n");
        return {
          size: Number(stdout.slice(0, newline)),
          bytes: base64ToBytes(stdout.slice(newline + 1)),
        };
      }),
    );

  const read = (path: string) =>
    Effect.gen(function* () {
      const pieces: Uint8Array[] = [];
      let offset = 0;
      let size = 0;
      do {
        const piece = yield* readPiece(path, offset);
        size = piece.size;
        if (piece.bytes.length === 0) break;
        pieces.push(piece.bytes);
        offset += piece.bytes.length;
      } while (offset < size);
      const out = new Uint8Array(offset);
      let at = 0;
      for (const piece of pieces) {
        out.set(piece, at);
        at += piece.length;
      }
      return out;
    });

  const files: SandboxOperations["files"] = {
    read,
    readText: (path) => Effect.map(read(path), (bytes) => decoder.decode(bytes)),
    write: (path, data) =>
      onSandbox((id) =>
        withBytes(
          id,
          toBytes(data),
          (decode) => `p=${quote(path)}
[ -d "$p" ] && { printf 'is a directory' >&2; exit 45; }
mkdir -p -- "$(dirname -- "$p")" || exit $?
${decode} > "$p"`,
        ).pipe(Effect.flatMap((result) => fileResult(path, result))),
      ).pipe(Effect.asVoid),
    list: (path) =>
      fileCall(
        path,
        `${ENTRY}[ -d "$p" ] || { printf 'not a directory' >&2; exit 45; }
p=\${p%/}
for f in "$p"/* "$p"/.[!.]* "$p"/..?*; do
  [ -e "$f" ] || [ -L "$f" ] || continue
  entry "$f"
done`,
      ).pipe(Effect.map(parseEntries)),
    stat: (path) =>
      fileCall(path, `${ENTRY}entry "$p"`).pipe(
        Effect.flatMap((stdout) => {
          const [entry] = parseEntries(stdout);
          return entry === undefined
            ? Effect.fail(new SandboxFileError({ path, reason: "stat printed nothing" }))
            : Effect.succeed(entry);
        }),
      ),
    remove: (path) =>
      onSandbox((id) =>
        Effect.flatMap(run(id, `rm -rf -- ${quote(path)}`), (r) => fileResult(path, r)),
      ).pipe(Effect.asVoid),
    makeDir: (path) =>
      onSandbox((id) =>
        Effect.flatMap(run(id, `mkdir -p -- ${quote(path)}`), (r) => fileResult(path, r)),
      ).pipe(Effect.asVoid),
  };

  const commandLine = (
    command: Command,
    options: { readonly env?: Readonly<Record<string, string>> } | undefined,
    timeoutSeconds?: number,
  ) =>
    [
      ...(timeoutSeconds === undefined ? [] : ["timeout", `${timeoutSeconds}`]),
      ...(options?.env === undefined || Object.keys(options.env).length === 0
        ? []
        : ["env", ...Object.entries(options.env).map(([key, value]) => `${key}=${value}`)]),
      ...(typeof command === "string" ? ["sh", "-c", command] : command),
    ]
      .map(quote)
      .join(" ");

  const exec = (command: Command, options?: ExecOptions) =>
    onSandbox((id) =>
      Effect.gen(function* () {
        const timeoutSeconds =
          options?.timeout === undefined ? undefined : ceilSeconds(options.timeout);
        const line = commandLine(command, options, timeoutSeconds);
        const cd = options?.cwd === undefined ? "" : `cd -- ${quote(options.cwd)} || exit $?\n`;
        const result =
          options?.stdin === undefined
            ? yield* run(id, `${cd}${line}`)
            : yield* withBytes(id, toBytes(options.stdin), (decode) => `${cd}${decode} | ${line}`);
        if (timeoutSeconds !== undefined && result.exitCode === TIMED_OUT) {
          return yield* new ExecTimedOut({
            timeoutSeconds,
            stdout: result.stdout,
            stderr: result.stderr,
          });
        }
        return result;
      }),
    );

  const poll = (pid: number, offsets: { readonly stdout: number; readonly stderr: number }) =>
    onSandbox((id) =>
      Effect.map(run(id, pollScript(pid, offsets)), (result) => parsePoll(result.stdout)),
    );

  const lost = (pid: number) =>
    Effect.flatMap(sandboxIdOf, (sandboxId) =>
      Effect.fail(new SandboxProcessLost({ sandboxId, processId: pid })),
    );

  const makeProcess = (
    pid: number,
    from: { readonly stdout: number; readonly stderr: number },
  ): Process => {
    const output = Stream.paginate(
      { offsets: from, idle: false },
      Effect.fnUntraced(function* (state) {
        if (state.idle) yield* Effect.sleep(OUTPUT_IDLE);
        const current = yield* poll(pid, state.offsets);
        const chunks: ProcessOutput[] = [];
        if (current.stdout.length > 0) chunks.push({ fd: "stdout", data: current.stdout });
        if (current.stderr.length > 0) chunks.push({ fd: "stderr", data: current.stderr });
        const offsets = {
          stdout: state.offsets.stdout + current.stdout.length,
          stderr: state.offsets.stderr + current.stderr.length,
        };
        const drained =
          offsets.stdout >= current.sizes.stdout && offsets.stderr >= current.sizes.stderr;
        if (current.status === "lost" && drained && chunks.length === 0) {
          return yield* lost(pid);
        }
        return [
          chunks,
          current.status !== "running" && current.status !== "lost" && drained
            ? Option.none()
            : Option.some({ offsets, idle: chunks.length === 0 }),
        ] as const;
      }),
    );
    const wait = onSandbox((id) =>
      run(id, `${processStatus(`${PROCESSES}/${pid}`, pid)}printf %s "$s"`),
    ).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: (result) => result.stdout !== "running",
      }),
      Effect.flatMap((result) =>
        result.stdout === "lost" ? lost(pid) : Effect.succeed({ exitCode: Number(result.stdout) }),
      ),
    );
    const kill = (signal: "SIGTERM" | "SIGKILL" = "SIGTERM") =>
      onSandbox((id) =>
        run(
          id,
          `D=${PROCESSES}/${pid}
[ -f "$D/exit" ] && exit 0
kill -0 ${pid} 2>/dev/null || exit 0
printf %s ${128 + SIGNALS[signal]} > "$D/killed"
kill -s ${signal.slice(3)} -- -${pid} 2>/dev/null
n=0
while kill -0 ${pid} 2>/dev/null && [ $n -lt 70 ]; do
  [ $n -eq 50 ] && { printf %s ${128 + SIGNALS.SIGKILL} > "$D/killed"; kill -s KILL -- -${pid} 2>/dev/null; }
  n=$((n + 1)); sleep 0.1
done`,
        ),
      ).pipe(Effect.asVoid);
    return { id: String(pid), processId: pid, output, kill, wait };
  };

  const start = (command: Command, options?: StartOptions) =>
    onSandbox((id) =>
      Effect.gen(function* () {
        const script = `D=${PROCESSES}/$$
finish() { printf %s "$1" > "$D/.exit" && mv -f "$D/.exit" "$D/exit"; }
rm -rf "$D" && mkdir -p "$D" || exit $?
${options?.cwd === undefined ? "" : `cd -- ${quote(options.cwd)} 2> "$D/err" || { finish $?; exit; }\n`}${commandLine(command, options)} > "$D/out" 2>> "$D/err" < /dev/null
finish $?`;
        const response = yield* ops.execInstance({
          id,
          command: script,
          background: true,
          name: `alchemy-${yield* randomHex(16)}`,
        });
        if (response.pid === undefined) return yield* new ExecNoProcessId({ command: script });
        return makeProcess(response.pid, { stdout: 0, stderr: 0 });
      }),
    );

  const settleTo =
    (id: string, target: sandbox.InstanceStatus) =>
    (ack: { readonly status: sandbox.InstanceStatus }) =>
      ack.status === target
        ? Effect.void
        : waitUntilSettled({
            resource: `The sandbox ${id}`,
            observe: ops.getInstance({ id }),
            settled: (instance) => instance.status === target || instance.status === "failed",
            state: (instance) => instance.status,
            spacing: "1 second",
            times: 45,
          }).pipe(
            Effect.flatMap((instance) =>
              instance.status === "failed"
                ? Effect.fail(
                    new SandboxLifecycleFailed({
                      sandboxId: id,
                      code: instance.status_reason?.code ?? "failed",
                      reason: instance.status_reason?.message ?? `${target} failed`,
                    }),
                  )
                : Effect.void,
            ),
          );

  const lifecycle = (
    call: (request: {
      readonly id: string;
    }) => Effect.Effect<{ readonly status: sandbox.InstanceStatus }, sandbox.Agent37OpError>,
    target: sandbox.InstanceStatus,
  ) => onSandbox((id) => Effect.flatMap(call({ id }), settleTo(id, target)));

  return {
    exec,
    start,
    processes: {
      attach: (processId) =>
        Effect.map(poll(processId, { stdout: 0, stderr: 0 }), (current) =>
          makeProcess(processId, current.sizes),
        ),
    },
    files,
    getTcpPort: (port?: number) =>
      onSandbox((id) =>
        Effect.map(ops.credentials, (config): Port => {
          const url = config.agentBaseUrl.replace(
            "{instanceId}",
            port === undefined ? id : `${id}-${port}`,
          );
          const send = (request: HttpClientRequest.HttpClientRequest) =>
            Effect.gen(function* () {
              const client = yield* HttpClient.HttpClient;
              const target = new URL(request.url, url);
              // The sandbox's own port at the user's deployed URL: no distilled operation covers it.
              return yield* client.execute(
                request.pipe(
                  HttpClientRequest.setUrl(`${url}${target.pathname}${target.search}`),
                  HttpClientRequest.removeHeader("host"),
                  HttpClientRequest.setHeader("x-agent37-key", Redacted.value(config.apiKey)),
                ),
              );
            }).pipe(Effect.provide(FetchHttpClient.layer));
          return { url, fetch: Sandbox.portFetch(send) };
        }),
      ),
    describe: () => onSandbox((id) => ops.getInstance({ id })),
    resume: () => lifecycle(ops.startInstance, lifecycleTargets.resume),
    stop: () => lifecycle(ops.stopInstance, lifecycleTargets.stop),
    sleep: () => lifecycle(ops.sleepInstance, lifecycleTargets.sleep),
    restart: () => lifecycle(ops.restartInstance, lifecycleTargets.restart),
    snapshot: (name, options) => onSandbox((id) => ops.snapshotInstance({ ...options, id, name })),
    logs: (options) => onSandbox((id) => ops.getInstanceLogs({ ...options, id })),
    metrics: (options) => onSandbox((id) => ops.getInstanceMetrics({ ...options, id })),
    events: (options) => onSandbox((id) => ops.listInstanceEvents({ ...options, id })),
    signedUrl: (port, options) =>
      onSandbox((id) => ops.createInstanceSignedUrl({ ...options, id, port })),
    backup: () => onSandbox((id) => ops.createInstanceBackup({ id })),
    backups: () =>
      onSandbox((id) => Effect.map(ops.listInstanceBackups({ id }), (listed) => listed.data)),
    restore: (backupId) => onSandbox((id) => ops.restoreInstance({ id, backup: backupId })),
  };
};

/**
 * Waits for a sandbox Agent37 answered with while it was still being
 * created or forked, until it runs.
 */
export const untilRunning = (ops: SandboxOps, instance: sandbox.Instance) =>
  instance.status === "running"
    ? Effect.succeed(instance)
    : waitUntilSettled({
        resource: `The sandbox ${instance.id}`,
        observe: ops.getInstance({ id: instance.id }),
        settled: (current) => current.status === "running" || current.status === "failed",
        state: (current) => current.status,
        spacing: "1 second",
        times: 45,
      }).pipe(
        Effect.flatMap((current) =>
          current.status === "failed"
            ? Effect.fail(
                new SandboxLifecycleFailed({
                  sandboxId: current.id,
                  code: current.status_reason?.code ?? "failed",
                  reason: current.status_reason?.message ?? "the sandbox failed to start",
                }),
              )
            : Effect.succeed(current),
        ),
      );

/** A handle to a sandbox created or connected at runtime, from what Agent37 returned. */
export const makeSandboxHandle = (
  ops: SandboxOps,
  info: sandbox.Instance,
  owner: Effect.Effect<Readonly<Record<string, string>>, never, RuntimeContext>,
): Agent37Sandbox => ({
  ...makeOperations(ops, Effect.succeed(info.id)),
  sandboxId: info.id,
  info,
  fork: (forkOptions: ForkOptions = {}) =>
    Effect.gen(function* () {
      const forked = yield* ops.forkInstance({
        ...forkOptions,
        id: info.id,
        metadata: { ...forkOptions.metadata, ...(yield* owner) },
      });
      return makeSandboxHandle(ops, yield* untilRunning(ops, forked), owner);
    }),
  delete: () =>
    ops.deleteInstance({ id: info.id }).pipe(
      Effect.asVoid,
      Effect.catchTag("ResourceNotFound", () => Effect.void),
    ),
});

/** A handle to a sandbox declared in the stack. */
export const makeConnectedSandbox = (
  ops: SandboxOps,
  sandboxIdOf: Effect.Effect<string, never, RuntimeContext>,
): ConnectedSandbox => ({
  ...makeOperations(ops, sandboxIdOf),
  sandboxId: sandboxIdOf,
});
