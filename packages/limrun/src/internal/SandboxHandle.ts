import { instanceConnectionFor } from "@distilled.cloud/limrun";
import * as limrun from "@distilled.cloud/limrun/limrun";
import * as macos from "@distilled.cloud/limrun/macos";
import type { ExecEvent } from "@distilled.cloud/limrun/macos";
import * as PortForward from "@distilled.cloud/limrun/PortForward";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Sandbox from "alchemy/Sandbox";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import { GuestCommandFailed, PortFetchUnavailable, ProcessStdinUnsupported } from "../Errors.ts";
import type { LimrunAuth } from "../LimrunBindings.ts";
import type {
  Command,
  ConnectedSandbox,
  EntryInfo,
  ExecOptions,
  ExecResult,
  LimrunSandbox,
  Port,
  Process,
  ProcessOutput,
  SandboxOperations,
  StartOptions,
} from "../SandboxClient.ts";
import { collectExec } from "./Exec.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

const concatBytes = (chunks: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

const execTimeoutSeconds = (timeout: Duration.Input) =>
  Math.max(1, Math.ceil(Duration.toMillis(Duration.fromInputUnsafe(timeout)) / 1000));

/** One zsh line: an argument vector is quoted, and stdin is redirected from a guest file. */
const commandLineOf = (command: Command, stdinPath?: string) => {
  const line = typeof command === "string" ? command : command.map(quote).join(" ");
  return stdinPath === undefined ? line : `{ ${line}\n} < ${quote(stdinPath)}`;
};

/** A guest path as a zsh word: a leading `~` is the guest's home, everything else is literal. */
const guestPathWord = (path: string) =>
  path === "~"
    ? `"$HOME"`
    : path.startsWith("~/")
      ? `"$HOME"/${quote(path.slice(2))}`
      : quote(path);

const stdinPath = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const id = yield* random.uuidV4();
  return `/tmp/alchemy-stdin-${id}`;
}).pipe(Effect.provide(SecureRandom.layerWebCrypto));

const envOf = (env: Readonly<Record<string, string>> | undefined) =>
  env === undefined ? undefined : Object.entries(env).map(([key, value]) => `${key}=${value}`);

const parentOf = (path: string) => {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const slash = trimmed.lastIndexOf("/");
  return {
    parent: slash < 0 ? undefined : slash === 0 ? "/" : trimmed.slice(0, slash),
    name: slash < 0 ? trimmed : trimmed.slice(slash + 1),
  };
};

const entryOf = (entry: macos.FileEntry): EntryInfo => ({
  path: entry.path,
  type: entry.isDirectory ? "directory" : "file",
  ...(entry.size === undefined ? {} : { size: entry.size }),
});

const makeOperations = (
  auth: LimrunAuth,
  sandboxIdOf: Effect.Effect<string, never, RuntimeContext>,
): SandboxOperations => {
  const describe = () =>
    Effect.flatMap(sandboxIdOf, (id) => auth.authorize(limrun.getMacosInstance({ id })));

  /** The guest services for the sandbox, from a fresh control-plane read (a fresh token). */
  const guest = Effect.map(describe(), (instance) =>
    Layer.mergeAll(
      instanceConnectionFor(instance),
      FetchHttpClient.layer,
      Socket.layerWebSocketConstructorGlobal,
    ),
  );

  const onGuest = <A, E extends { readonly _tag: string }, R>(call: Effect.Effect<A, E, R>) =>
    Effect.flatMap(guest, (services) => Effect.provide(call, services)).pipe(
      Effect.retry({ while: (error) => error._tag === "InstanceTokenRejected", times: 2 }),
    );

  const events = (execId: string) =>
    guest.pipe(
      Effect.map((services) => macos.streamExecEvents({ execId }).pipe(Stream.provide(services))),
      Stream.unwrap,
    );

  const outputOf = (execId: string) =>
    events(execId).pipe(
      Stream.filter(
        (event): event is Extract<ExecEvent, { readonly _tag: "Stdout" | "Stderr" }> =>
          event._tag === "Stdout" || event._tag === "Stderr",
      ),
      Stream.map((event): ProcessOutput => ({
        fd: event._tag === "Stdout" ? "stdout" : "stderr",
        data: encoder.encode(`${event.line}\n`),
      })),
    );

  const resultOf = (execId: string) =>
    collectExec(events(execId)).pipe(
      Effect.map((collected): ExecResult => ({ ...collected, execId })),
    );

  const startExec = (command: Command, options?: StartOptions, stdinPath?: string) => {
    const env = envOf(options?.env);
    return onGuest(
      macos.createExec({
        command: "run",
        commandLine: commandLineOf(command, stdinPath),
        ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(env === undefined ? {} : { env }),
        ...(options?.timeout === undefined
          ? {}
          : { timeoutSeconds: execTimeoutSeconds(options.timeout) }),
      }),
    ).pipe(Effect.map((exec) => exec.execId));
  };

  const exec = (command: Command, options?: ExecOptions) => {
    const stdin = options?.stdin;
    if (stdin === undefined) return Effect.flatMap(startExec(command, options), resultOf);
    return Effect.acquireUseRelease(
      stdinPath.pipe(Effect.tap((path) => onGuest(macos.putFile({ path, body: stdin })))),
      (path) => Effect.flatMap(startExec(command, options, path), resultOf),
      (path) =>
        onGuest(macos.deleteFile({ path })).pipe(Effect.timeout("10 seconds"), Effect.ignore),
    );
  };

  const makeProcess = (execId: string): Process => ({
    id: execId,
    output: outputOf(execId),
    write: () =>
      Effect.fail(
        new ProcessStdinUnsupported({
          message: "Limrun's guest API has no stdin for a running execution",
          execId,
        }),
      ),
    kill: () => onGuest(macos.cancelExec({ execId })).pipe(Effect.asVoid),
    wait: resultOf(execId),
  });

  const guestCommand = (command: Command) =>
    Effect.flatMap(exec(command), (result) =>
      result.exitCode === 0
        ? Effect.void
        : Effect.fail(
            new GuestCommandFailed({
              message: `${typeof command === "string" ? command : command.join(" ")} exited with ${result.exitCode}`,
              exitCode: result.exitCode,
              stderr: result.stderr,
            }),
          ),
    );

  const read = (path: string) =>
    macos.getFile({ path }).pipe(
      Effect.flatMap((file) => Stream.runCollect(file.body)),
      onGuest,
      Effect.map(concatBytes),
    );

  const list = (path: string) =>
    onGuest(macos.listFiles({ path })).pipe(Effect.map((listed) => listed.entries.map(entryOf)));

  const files: SandboxOperations["files"] = {
    read,
    readText: (path) => Effect.map(read(path), (bytes) => decoder.decode(bytes)),
    write: (path, data) => onGuest(macos.putFile({ path, body: data })).pipe(Effect.asVoid),
    list,
    stat: (path) => {
      const { parent, name } = parentOf(path);
      if (name === "") return Effect.succeed<EntryInfo>({ path, type: "directory" });
      return onGuest(macos.listFiles(parent === undefined ? {} : { path: parent })).pipe(
        Effect.flatMap((listed) => {
          const entry = listed.entries.find((candidate) => candidate.name === name);
          return entry === undefined
            ? Effect.fail(new macos.FileNotFound({ message: `${path}: No such file or directory` }))
            : Effect.succeed(entryOf(entry));
        }),
      );
    },
    remove: (path) => onGuest(macos.deleteFile({ path })).pipe(Effect.asVoid),
    makeDir: (path) => guestCommand(`mkdir -p -- ${guestPathWord(path)}`),
  };

  const getTcpPort = (port: number) =>
    Effect.succeed<Port>({
      port,
      connect: Effect.flatMap(guest, (services) =>
        Effect.provide(PortForward.connectGuestPort({ port }), services),
      ),
      fetch: Sandbox.portFetch(() =>
        Effect.fail(
          new PortFetchUnavailable({
            message: `HTTP over the port forward to guest port ${port} is not implemented yet; use connect for raw TCP`,
            port,
          }),
        ),
      ),
    });

  return {
    exec,
    start: (command, options) => Effect.map(startExec(command, options), makeProcess),
    processes: {
      attach: (id) => Effect.succeed(makeProcess(id)),
    },
    files,
    getTcpPort,
    describe,
  };
};

/** A handle to a sandbox created or connected at runtime, from what Limrun returned. */
export const makeSandboxHandle = (auth: LimrunAuth, info: limrun.MacOSInstance): LimrunSandbox => ({
  ...makeOperations(auth, Effect.succeed(info.metadata.id)),
  sandboxId: info.metadata.id,
  info,
  delete: () =>
    auth.authorize(limrun.deleteMacosInstance({ id: info.metadata.id })).pipe(Effect.asVoid),
});

/** A handle to a sandbox declared in the stack. */
export const makeConnectedSandbox = (
  auth: LimrunAuth,
  sandboxIdOf: Effect.Effect<string, never, RuntimeContext>,
): ConnectedSandbox => ({
  ...makeOperations(auth, sandboxIdOf),
  sandboxId: sandboxIdOf,
});
