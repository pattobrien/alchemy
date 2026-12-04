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
import * as Ref from "effect/Ref";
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
  InvalidEnvName,
  type Port,
  type Process,
  type ProcessOutput,
  SandboxFileError,
  SandboxFileNotFound,
  SandboxLifecycleFailed,
  type SandboxOperations,
  SandboxProcessLost,
  SandboxProcessNotFound,
  type StartOptions,
} from "../SandboxClient.ts";
import { waitUntilSettled } from "./Settle.ts";

export const WRITE_PIECE = 512 * 1024;

export const READ_PIECE = 256 * 1024;

const NOT_FOUND = 44;

const TIMED_OUT = new Set([124, 137]);

const KILL_AFTER_SECONDS = 5;

const PROCESSES = "/tmp/.alchemy-agent37/proc";

export const OUTPUT_PIECE = 128 * 1024;

export const OUTPUT_IDLE = Duration.millis(500);

const SIGNALS = { SIGTERM: 15, SIGKILL: 9 } as const;

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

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

const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

const randomHex = (bytes: number) =>
  Effect.sync(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  );

const ceilSeconds = (timeout: Duration.Input) =>
  Math.max(1, Math.ceil(Duration.toMillis(Duration.fromInputUnsafe(timeout)) / 1000));

const isProcessId = (pid: number) => Number.isSafeInteger(pid) && pid > 1;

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

const IDENTITY = `identity() { printf '%s %s' "$(cat /proc/sys/kernel/random/boot_id)" "$(sed 's/^.*[)] //' "/proc/$1/stat" 2>/dev/null | cut -d' ' -f20)"; }
`;

const processScript = (pid: number, body: string) => `${IDENTITY}D=${PROCESSES}/${pid}
alive() { [ -f "$D/start" ] && [ "$(identity ${pid})" = "$(cat "$D/start")" ]; }
if [ ! -f "$D/start" ]; then s=lost
elif [ -f "$D/exit" ]; then s=$(cat "$D/exit")
elif alive; then s=running
elif [ -f "$D/killed" ]; then s=$(cat "$D/killed")
elif [ -f "$D/exit" ]; then s=$(cat "$D/exit")
else s=lost; fi
size() { if [ -f "$1" ]; then wc -c < "$1" | tr -d ' '; else echo 0; fi; }
o=$(size "$D/out"); e=$(size "$D/err")
${body}`;

const statusScript = (pid: number) => processScript(pid, `printf '%s\\n%s\\n%s\\n' "$s" "$o" "$e"`);

const pollScript = (pid: number, offsets: { readonly stdout: number; readonly stderr: number }) =>
  processScript(
    pid,
    `piece() { if [ -f "$1" ]; then tail -c +$(($2 + 1)) "$1" | head -c ${OUTPUT_PIECE} | base64 | tr -d '\\n'; fi; echo; }
printf '%s\\n%s\\n%s\\n' "$s" "$o" "$e"
piece "$D/out" ${offsets.stdout}
piece "$D/err" ${offsets.stderr}
case $s in
  running|lost) ;;
  *) if [ $((o - ${offsets.stdout})) -le ${OUTPUT_PIECE} ] && [ $((e - ${offsets.stderr})) -le ${OUTPUT_PIECE} ]; then rm -rf "$D"; fi ;;
esac`,
  );

type ProcessStatus = number | "running" | "lost";

interface Poll {
  readonly status: ProcessStatus;
  readonly sizes: { readonly stdout: number; readonly stderr: number };
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
}

const parseStatus = (status: string): ProcessStatus =>
  status === "running" || status === "lost" ? status : Number(status);

const parsePoll = (stdout: string): Poll => {
  const [status = "lost", out = "0", err = "0", outPiece = "", errPiece = ""] = stdout.split("\n");
  return {
    status: parseStatus(status),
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

const makeOperations = (
  ops: SandboxOps,
  sandboxIdOf: Effect.Effect<string, never, RuntimeContext>,
): SandboxOperations => {
  const onSandbox = <A, E, R>(call: (id: string) => Effect.Effect<A, E, R>) =>
    Effect.flatMap(sandboxIdOf, call);

  const run = (id: string, command: string) =>
    Effect.gen(function* () {
      const hex = yield* randomHex(16);
      const response = yield* ops.execInstance({ id, command, name: `alchemy-${hex}` });
      if (response.exit_code === undefined) return yield* new ExecNoExitCode({ sandboxId: id });
      return {
        exitCode: response.exit_code,
        stdout: response.stdout ?? "",
        stderr: response.stderr ?? "",
        truncated: response.truncated ?? false,
      } satisfies ExecResult;
    });

  const withBytes = (id: string, bytes: Uint8Array, script: (decode: string) => string) =>
    Effect.gen(function* () {
      const b64 = bytesToBase64(bytes);
      if (b64.length <= WRITE_PIECE) {
        return yield* run(id, script(`printf %s '${b64}' | base64 -d`));
      }
      const hex = yield* randomHex(16);
      const staged = `/tmp/.alchemy-agent37-${hex}`;
      const lastAt = (Math.ceil(b64.length / WRITE_PIECE) - 1) * WRITE_PIECE;
      return yield* Effect.gen(function* () {
        for (let at = 0; at < lastAt; at += WRITE_PIECE) {
          const piece = yield* run(
            id,
            `printf %s '${b64.slice(at, at + WRITE_PIECE)}' >> ${staged}`,
          );
          if (piece.exitCode !== 0) {
            return yield* new SandboxFileError({ path: staged, reason: piece.stderr.trim() });
          }
        }
        return yield* run(
          id,
          `printf %s '${b64.slice(lastAt)}' >> ${staged} || { c=$?; rm -f ${staged}; exit $c; }
(
${script(`base64 -d < ${staged}`)}
)
c=$?; rm -f ${staged}; exit $c`,
        );
      }).pipe(Effect.onError(() => Effect.ignore(run(id, `rm -f ${staged}`))));
    });

  const fileResult = (
    path: string,
    result: ExecResult,
  ): Effect.Effect<string, SandboxFileNotFound | SandboxFileError> =>
    result.truncated
      ? Effect.fail(
          new SandboxFileError({ path, reason: "the answer passed Agent37's 512 KB output cap" }),
        )
      : result.exitCode === 0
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
      `[ -e "$p" ] || { printf 'no such file or directory' >&2; exit ${NOT_FOUND}; }
[ -d "$p" ] && { printf 'is a directory' >&2; exit 45; }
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

  const write = (path: string, data: string | Uint8Array) =>
    onSandbox((id) =>
      Effect.gen(function* () {
        const hex = yield* randomHex(8);
        const result = yield* withBytes(
          id,
          toBytes(data),
          (decode) => `p=${quote(path)}
[ -d "$p" ] && { printf 'is a directory' >&2; exit 45; }
mkdir -p -- "$(dirname -- "$p")" || exit $?
t="$p.alchemy-${hex}"
trap 'rm -f -- "$t"' EXIT
${decode} > "$t" && mv -f -- "$t" "$p"`,
        );
        return yield* fileResult(path, result);
      }),
    ).pipe(Effect.asVoid);

  const files: SandboxOperations["files"] = {
    read,
    readText: (path) => Effect.map(read(path), (bytes) => decoder.decode(bytes)),
    write,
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
  ): Effect.Effect<string, InvalidEnvName> => {
    const env = Object.entries(options?.env ?? {});
    const invalid = env.find(([name]) => !ENV_NAME.test(name));
    if (invalid !== undefined) return Effect.fail(new InvalidEnvName({ envName: invalid[0] }));
    return Effect.succeed(
      [
        ...(timeoutSeconds === undefined
          ? []
          : ["timeout", "-k", `${KILL_AFTER_SECONDS}`, `${timeoutSeconds}`]),
        ...(env.length === 0 ? [] : ["env", ...env.map(([name, value]) => `${name}=${value}`)]),
        ...(typeof command === "string" ? ["sh", "-c", command] : command),
      ]
        .map(quote)
        .join(" "),
    );
  };

  const exec = (command: Command, options?: ExecOptions) =>
    onSandbox((id) =>
      Effect.gen(function* () {
        const timeoutSeconds =
          options?.timeout === undefined ? undefined : ceilSeconds(options.timeout);
        const line = yield* commandLine(command, options, timeoutSeconds);
        const cd = options?.cwd === undefined ? "" : `cd -- ${quote(options.cwd)} || exit $?\n`;
        const result =
          options?.stdin === undefined
            ? yield* run(id, `${cd}${line}`)
            : yield* withBytes(id, toBytes(options.stdin), (decode) => `${cd}${decode} | ${line}`);
        if (timeoutSeconds !== undefined && TIMED_OUT.has(result.exitCode)) {
          return yield* new ExecTimedOut({
            timeoutSeconds,
            stdout: result.stdout,
            stderr: result.stderr,
          });
        }
        return result;
      }),
    );

  const lost = (pid: number) =>
    Effect.flatMap(sandboxIdOf, (sandboxId) =>
      Effect.fail(new SandboxProcessLost({ sandboxId, processId: pid })),
    );

  const notFound = (pid: number) =>
    Effect.flatMap(sandboxIdOf, (sandboxId) =>
      Effect.fail(new SandboxProcessNotFound({ sandboxId, processId: pid })),
    );

  const statusOf = (pid: number) =>
    onSandbox((id) =>
      Effect.map(run(id, statusScript(pid)), (result) => {
        const [status = "lost", out = "0", err = "0"] = result.stdout.split("\n");
        return {
          status: parseStatus(status),
          sizes: { stdout: Number(out), stderr: Number(err) },
        };
      }),
    );

  const makeProcess = (
    pid: number,
    from: { readonly stdout: number; readonly stderr: number },
  ): Process => {
    const exited = Ref.makeUnsafe<number | undefined>(undefined);
    const output = Stream.paginate(
      { offsets: from, idle: false },
      Effect.fnUntraced(function* (state) {
        if (state.idle) yield* Effect.sleep(OUTPUT_IDLE);
        const current = yield* onSandbox((id) =>
          Effect.map(run(id, pollScript(pid, state.offsets)), (result) => parsePoll(result.stdout)),
        );
        const chunks: ProcessOutput[] = [];
        if (current.stdout.length > 0) chunks.push({ fd: "stdout", data: current.stdout });
        if (current.stderr.length > 0) chunks.push({ fd: "stderr", data: current.stderr });
        const offsets = {
          stdout: state.offsets.stdout + current.stdout.length,
          stderr: state.offsets.stderr + current.stderr.length,
        };
        const drained =
          offsets.stdout >= current.sizes.stdout && offsets.stderr >= current.sizes.stderr;
        if (current.status === "lost") {
          if (drained && chunks.length === 0) return yield* lost(pid);
        } else if (current.status !== "running" && drained) {
          yield* Ref.set(exited, current.status);
          return [chunks, Option.none()] as const;
        }
        return [chunks, Option.some({ offsets, idle: chunks.length === 0 })] as const;
      }),
    );
    const wait = Effect.gen(function* () {
      const cached = yield* Ref.get(exited);
      if (cached !== undefined) return { exitCode: cached };
      const settled = yield* statusOf(pid).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("1 second"),
          until: (current) => current.status !== "running",
        }),
      );
      if (settled.status === "running" || settled.status === "lost") {
        const finished = yield* Ref.get(exited);
        if (finished !== undefined) return { exitCode: finished };
        return yield* lost(pid);
      }
      return { exitCode: settled.status };
    });
    const kill = (signal: "SIGTERM" | "SIGKILL" = "SIGTERM") =>
      onSandbox((id) =>
        run(
          id,
          `${IDENTITY}D=${PROCESSES}/${pid}
alive() { [ -f "$D/start" ] && [ "$(identity ${pid})" = "$(cat "$D/start")" ]; }
[ -f "$D/start" ] || exit 0
[ -f "$D/exit" ] && exit 0
alive || exit 0
printf %s ${128 + SIGNALS[signal]} > "$D/killed"
kill -s ${signal.slice(3)} -- -${pid} 2>/dev/null
n=0
while alive && [ $n -lt 70 ]; do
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
        const line = yield* commandLine(command, options);
        const cd =
          options?.cwd === undefined
            ? ""
            : `cd -- ${quote(options.cwd)} 2> "$D/err" || { finish $?; exit; }\n`;
        const hex = yield* randomHex(16);
        const response = yield* ops.execInstance({
          id,
          background: true,
          name: `alchemy-${hex}`,
          command: `${IDENTITY}D=${PROCESSES}/$$
finish() { printf %s "$1" > "$D/.exit" && mv -f "$D/.exit" "$D/exit"; }
rm -rf "$D" && mkdir -p "$D" || exit $?
identity $$ > "$D/.start" && mv -f "$D/.start" "$D/start" || exit $?
${cd}${line} > "$D/out" 2>> "$D/err" < /dev/null
finish $?`,
        });
        const pid = response.pid;
        if (pid === undefined || !isProcessId(pid)) {
          return yield* new ExecNoProcessId({ sandboxId: id });
        }
        const started = yield* run(
          id,
          `n=0
while [ ! -f ${PROCESSES}/${pid}/start ] && [ $n -lt 50 ]; do n=$((n + 1)); sleep 0.1; done
[ -f ${PROCESSES}/${pid}/start ]`,
        );
        if (started.exitCode !== 0) return yield* lost(pid);
        return makeProcess(pid, { stdout: 0, stderr: 0 });
      }),
    );

  const attach = (processId: number) =>
    Effect.gen(function* () {
      if (!isProcessId(processId)) return yield* notFound(processId);
      const current = yield* statusOf(processId);
      if (current.status === "lost") return yield* notFound(processId);
      return makeProcess(processId, current.sizes);
    });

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
    processes: { attach },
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
              return yield* client.execute(
                request.pipe(
                  HttpClientRequest.setUrl(`${url}${target.pathname}${target.search}`),
                  HttpClientRequest.removeHeader("host"),
                  HttpClientRequest.setHeader("x-agent37-key", Redacted.value(config.apiKey)),
                ),
              );
            }).pipe(
              Effect.provide(FetchHttpClient.layer),
              Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
            );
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

export const untilRunning = (
  ops: SandboxOps,
  instance: sandbox.Instance,
): Effect.Effect<sandbox.Instance, SandboxLifecycleFailed> => {
  const running: Effect.Effect<sandbox.Instance, SandboxLifecycleFailed> =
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
          Effect.mapError((error) =>
            error._tag === "Agent37.SandboxLifecycleFailed"
              ? error
              : new SandboxLifecycleFailed({
                  sandboxId: instance.id,
                  code: error._tag,
                  reason: error.message,
                }),
          ),
        );
  return running.pipe(Effect.onError(() => Effect.ignore(ops.deleteInstance({ id: instance.id }))));
};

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
      const ownerMetadata = yield* owner;
      const forked = yield* ops.forkInstance({
        ...forkOptions,
        id: info.id,
        metadata: { ...forkOptions.metadata, ...ownerMetadata },
      });
      const running = yield* untilRunning(ops, forked);
      return makeSandboxHandle(ops, running, owner);
    }),
  delete: () =>
    ops.deleteInstance({ id: info.id }).pipe(
      Effect.asVoid,
      Effect.catchTag("ResourceNotFound", () => Effect.void),
    ),
});

export const makeConnectedSandbox = (
  ops: SandboxOps,
  sandboxIdOf: Effect.Effect<string, never, RuntimeContext>,
): ConnectedSandbox => ({
  ...makeOperations(ops, sandboxIdOf),
  sandboxId: sandboxIdOf,
});
