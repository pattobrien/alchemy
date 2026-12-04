import * as macos from "@distilled.cloud/limrun/macos";
import * as Bundle from "alchemy/Bundle/Bundle";
import { findCwdForBundle, resolveMainPath } from "alchemy/Bundle/TempRoot";
import { envString } from "alchemy/RuntimeContext";
import { sha256Object } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type * as rolldown from "rolldown";
import { InvalidEnvName, ProgramStartFailed } from "../Errors.ts";

/** What a sandbox's program is: the props that shape its bundle. */
export interface ProgramSource {
  readonly main: string;
  readonly handler?: string;
  readonly isExternal?: boolean;
  readonly build?: Bundle.BundleConfig;
}

/** The running program, as recorded in the sandbox's attributes. */
export interface ProgramState {
  /** Port the program listens on inside the sandbox. */
  readonly port: number;
  /** Content hash of the bundled program. */
  readonly codeHash: string;
  /** Hash of the process environment. */
  readonly envHash: string;
}

export const DEFAULT_PORT = 3000;
const DIR = ".alchemy/program";
const GUEST_DIR = `"$HOME/${DIR}"`;
const PID_FILE = `"$HOME/${DIR}/pid"`;
const LOG_FILE = `"$HOME/${DIR}/program.log"`;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const makeBootstrap =
  (handler: string) =>
  (importPath: string): string =>
    `
import { bootstrap } from "@alchemy.run/limrun/Bootstrap";
import { ${handler} as entrypoint } from ${JSON.stringify(importPath)};

await bootstrap(entrypoint);
`;

const shellQuote = (value: unknown) => `'${(envString(value) ?? "").replaceAll("'", `'\\''`)}'`;

const renderEnv = (env: Record<string, unknown>) =>
  Object.entries(env)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([key, value]) =>
        `${key}=${shellQuote(Redacted.isRedacted(value) ? Redacted.value(value) : value)}`,
    )
    .join("\n") + "\n";

/** Bundle `main` for Node, with the Limrun bootstrap around an Effect program. */
export const bundleProgram = Effect.fn(function* (source: ProgramSource) {
  const virtualEntryPlugin = yield* Bundle.virtualEntryPlugin;
  const realMain = yield* resolveMainPath(source.main);
  const cwd = yield* findCwdForBundle(realMain);
  const plugins: rolldown.RolldownPluginOption = source.isExternal
    ? undefined
    : virtualEntryPlugin(makeBootstrap(source.handler ?? "default"));
  const output = yield* Bundle.build(
    {
      ...source.build?.input,
      input: realMain,
      cwd,
      platform: "node",
      resolve: {
        conditionNames: [...Bundle.NODE_CONDITION_NAMES],
        ...source.build?.input?.resolve,
      },
      plugins: [source.build?.input?.plugins, plugins],
    },
    {
      ...source.build?.output,
      format: "esm",
      sourcemap: source.build?.output?.sourcemap ?? false,
      minify: source.build?.output?.minify ?? false,
      entryFileNames: "index.mjs",
    },
    source.build,
  );
  const files = output.files.map((file) => ({
    path: file.path,
    content:
      typeof file.content === "string" ? new TextEncoder().encode(file.content) : file.content,
  }));
  return { files, hash: (yield* sha256Object({ bundle: output.hash })).slice(0, 16) };
});

/** The hash of a process environment. */
export const envHashOf = (env: Record<string, unknown>) =>
  Effect.map(sha256Object({ env: renderEnv(env) }), (hash) => hash.slice(0, 16));

/** Run a command line in the sandbox and wait for it to exit. */
export const runInGuest = Effect.fn(function* (commandLine: string, timeoutSeconds: number) {
  const { execId } = yield* macos.createExec({ command: "run", commandLine, timeoutSeconds });
  const events = yield* Stream.runCollect(macos.streamExecEvents({ execId })).pipe(
    Effect.retry({
      while: (error) => error._tag === "ExecStreamClosed",
      schedule: Schedule.spaced("500 millis"),
      times: 3,
    }),
  );
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode = -1;
  for (const event of events) {
    if (event._tag === "Stdout") stdout.push(event.line);
    if (event._tag === "Stderr") stderr.push(event.line);
    if (event._tag === "ExitCode") exitCode = event.exitCode;
  }
  return { exitCode, stdout, stderr };
});

const listening = (port: number) => `curl -s -o /dev/null --max-time 2 http://127.0.0.1:${port}/`;

/** Whether the program's process still runs and answers on its port. */
export const isProgramRunning = (state: ProgramState) =>
  runInGuest(`kill -0 "$(cat ${PID_FILE})" 2>/dev/null && ${listening(state.port)}`, 10).pipe(
    Effect.map((result) => result.exitCode === 0),
  );

/**
 * Upload the bundle and (re)start the process, unless the same bundle and
 * environment already run. Returns the program's state.
 */
export const deployProgram = Effect.fn(function* (input: {
  readonly id: string;
  readonly source: ProgramSource;
  readonly port: number;
  readonly env: Record<string, unknown>;
  readonly previous: ProgramState | undefined;
  readonly note: (message: string) => Effect.Effect<void>;
}) {
  const { id, port } = input;
  const badName = Object.keys(input.env).find((name) => !ENV_NAME.test(name));
  if (badName !== undefined) {
    return yield* new InvalidEnvName({
      message: `${id}'s env has ${JSON.stringify(badName)}, which is not a shell variable name`,
      envName: badName,
    });
  }
  const envHash = yield* envHashOf(input.env);
  const { files, hash } = yield* bundleProgram(input.source);

  const previous = input.previous;
  const running =
    previous !== undefined &&
    previous.codeHash === hash &&
    previous.envHash === envHash &&
    previous.port === port &&
    (yield* isProgramRunning(previous));
  if (running) return previous;

  const guestDir = `"$HOME/${DIR}/${hash}"`;
  const prepared = yield* runInGuest(
    `mkdir -p ${guestDir} && (umask 077 && : > ${guestDir}/.env) && printf %s "$HOME"`,
    10,
  );
  const home = prepared.stdout.join("");
  if (prepared.exitCode !== 0 || !home.startsWith("/")) {
    return yield* new ProgramStartFailed({
      message: `${id}'s program folder could not be prepared (exit code ${prepared.exitCode})`,
      log: [...prepared.stdout, ...prepared.stderr].join("\n"),
    });
  }
  const dir = `${home}/${DIR}/${hash}`;
  yield* input.note(`Uploading ${id}'s program...`);
  yield* Effect.forEach(
    files,
    (file, i) =>
      macos.putFile({ path: `${dir}/${i === 0 ? "index.mjs" : file.path}`, body: file.content }),
    { concurrency: 4, discard: true },
  );
  yield* macos.putFile({ path: `${dir}/.env`, body: renderEnv(input.env) });

  yield* input.note(`Starting ${id}'s program on port ${port}...`);
  const started = yield* runInGuest(
    [
      `cd ${guestDir} || exit 1`,
      `[ -f ${PID_FILE} ] && kill "$(cat ${PID_FILE})" 2>/dev/null`,
      `lsof -ti tcp:${port} -sTCP:LISTEN | xargs kill 2>/dev/null`,
      `for i in {1..40}; do lsof -ti tcp:${port} -sTCP:LISTEN >/dev/null || break; sleep 0.25; done`,
      `set -a; . ${guestDir}/.env; set +a`,
      `nohup node ${guestDir}/index.mjs > ${LOG_FILE} 2>&1 < /dev/null &`,
      `echo $! > ${PID_FILE}`,
    ].join("\n"),
    30,
  );
  if (started.exitCode !== 0) {
    return yield* new ProgramStartFailed({
      message: `${id}'s program did not start (exit code ${started.exitCode})`,
      log: [...started.stdout, ...started.stderr].join("\n"),
    });
  }

  const ready = yield* runInGuest(
    `kill -0 "$(cat ${PID_FILE})" 2>/dev/null || { echo exited; exit 0; }; ${listening(port)} && echo listening || echo starting`,
    10,
  ).pipe(
    Effect.map((result) => result.stdout.join("").trim()),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (state) => state !== "starting",
      times: 30,
    }),
  );
  if (ready !== "listening") {
    const log = yield* runInGuest(`tail -c 4000 ${LOG_FILE}`, 10);
    return yield* new ProgramStartFailed({
      message:
        ready === "exited"
          ? `${id}'s program exited before listening on port ${port}`
          : `${id}'s program did not listen on port ${port} within 30 seconds`,
      log: log.stdout.join("\n"),
    });
  }
  yield* runInGuest(
    `find ${GUEST_DIR} -mindepth 1 -maxdepth 1 -type d ! -name ${hash} -exec rm -rf {} +`,
    10,
  );
  return { port, codeHash: hash, envHash } satisfies ProgramState;
});
