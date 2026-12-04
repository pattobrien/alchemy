import type { RunCommandSyncRequest } from "@distilled.cloud/namespacelabs/unstable/compute_command";

/** The operating systems a devbox handle drives. */
export type DevboxOs = "linux" | "macos";

export const isDevboxOs = (os: string | undefined): os is DevboxOs =>
  os === "linux" || os === "macos";

interface Platform {
  /** RunCommand's target container; unset reaches the macOS VM itself. */
  readonly container: string | undefined;
  /** Runs `$1` with the rest of the arguments, as the devbox user in their environment. */
  readonly enter: string;
  /** The default working directory, `$NAMESPACE_DEVBOX_WORKSPACE_DIR`. */
  readonly workspace: string;
  /** Prefix that starts a background command in its own process group. */
  readonly group: string;
  /** Turns on job control so `group` gives a process group, where it has to. */
  readonly jobControl: string;
  /** Prefix that starts a command that outlives the RunCommand call. */
  readonly detach: string;
  readonly tmux: string;
  readonly boxctl: string;
}

const LINUX_WORKSPACE = "/workspaces";
const LINUX_TASKS = "/.namespace/tasks";
const MACOS_WORKSPACE = "/Volumes/devbox/workspace";
const MACOS_TASKS = "/var/run/devbox/tasks";
const MACOS_PATH =
  "/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/nsc/bin";

const PLATFORMS: Record<DevboxOs, Platform> = {
  linux: {
    container: "devbox",
    enter: `s=$1; shift
exec /usr/bin/sudo -n -H -u devbox /usr/bin/env PATH="/home/devbox/.devbox/bin:/vendor/docker:/nsc/bin:$PATH" NAMESPACE_DEVBOX_WORKSPACE_DIR=${LINUX_WORKSPACE} NAMESPACE_DEVBOX_TASKS_DIR=${LINUX_TASKS} LANG=C.UTF-8 LC_ALL=C.UTF-8 /bin/sh -c "$s" alchemy "$@"`,
    workspace: LINUX_WORKSPACE,
    group: "setsid ",
    jobControl: "",
    detach: "setsid nohup ",
    tmux: "/.namespace/devbox/tmux",
    boxctl: "/.namespace/devbox/boxctl",
  },
  macos: {
    container: undefined,
    enter: `s=$1; shift
exec /usr/bin/sudo -n /bin/launchctl asuser "$(/usr/bin/id -u)" /usr/bin/sudo -n -H -u "$(/usr/bin/id -un)" /usr/bin/env PATH="$HOME/.devbox/bin:${MACOS_PATH}" NAMESPACE_DEVBOX_WORKSPACE_DIR=${MACOS_WORKSPACE} NAMESPACE_DEVBOX_TASKS_DIR=${MACOS_TASKS} LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 /bin/sh -c "$s" alchemy "$@"`,
    workspace: MACOS_WORKSPACE,
    group: "",
    jobControl: "set -m",
    detach: "nohup ",
    tmux: "/opt/homebrew/bin/tmux",
    boxctl: "$HOME/.devbox/bin/boxctl",
  },
};

export const workspaceOf = (os: DevboxOs) => PLATFORMS[os].workspace;

/** How long the keep-alive marker is held after the last call. */
export const KEEP_ALIVE_HOLD_SECONDS = 120;

/** The task marker a devbox holds while a handle uses it. */
export const KEEP_ALIVE_MARKER = "alchemy-sandbox";

/** How many 0.2 s polls a follower or a waiter runs before it hands back to the client. */
export const FOLLOW_POLLS = 300;

/** The most base64 one call carries as arguments. */
export const PAYLOAD_PER_CALL = 512 * 1024;

const ARG_CHUNK = 64 * 1024;

/**
 * Every script starts with the reply nonce, works under one state directory
 * per devbox user, and ends its stderr with the nonce and a status.
 */
const PRELUDE = `N=$1; shift
R=/tmp/alchemy-sandbox-$(id -u)
u=$(umask); umask 077; mkdir -p "$R/p" "$R/t" "$R/k" "$R/u"; umask "$u"
say() { printf '%s%s' "$N" "$1" >&2; }
`;

const payloadInto = (dest: string) => `m=$1; shift
case "$m" in
  i) b=$(mktemp "$R/u/b.XXXXXX"); c=$1; shift
     while [ "$c" -gt 0 ]; do printf %s "$1" >> "$b"; shift; c=$((c-1)); done
     base64 -d < "$b" > ${dest}; rm -f "$b" ;;
  f) mv "$R/u/$1" ${dest}; shift ;;
esac
`;

const ENV = `e=$1; shift
while [ "$e" -gt 0 ]; do export "$1"; shift; e=$((e-1)); done
k=$1; shift
if [ "$k" = sh ]; then set -- /bin/sh -c "$1"; fi
`;

const exec = (p: Platform) => `${PRELUDE}cwd=$1 t=$2; shift 2
i=$(mktemp "$R/u/i.XXXXXX")
trap 'rm -f "$i" "$i.t"' EXIT
${payloadInto(`"$i"`)}${ENV}if ! cd "$cwd" 2>/dev/null; then say "scannot enter $cwd"; exit 0; fi
exec 4>&2 2>/dev/null
if [ -z "$t" ]; then
  "$@" < "$i" 2>&4 4>&- &
  wait $!; x=$?
  exec 2>&4 4>&-; say "x$x"; exit 0
fi
${p.jobControl}
${p.group}"$@" < "$i" 2>&4 4>&- &
c=$!
( trap 'kill $s; exit 0' TERM
  sleep "$t" & s=$!; wait $s
  : > "$i.t"; kill -TERM -$c; sleep 2; kill -KILL -$c ) </dev/null >/dev/null 2>&1 4>&- &
w=$!
wait $c; x=$?
kill $w
exec 2>&4 4>&-
if [ -e "$i.t" ]; then say t; else say "x$x"; fi
`;

const run = (p: Platform) => `D=$1 cwd=$2 src=$3; shift 3
echo $$ > "$D/wrapper"
${ENV}if ! cd "$cwd" 2>/dev/null; then echo "cannot enter $cwd" > "$D/fail"; exit 0; fi
[ -p "$src" ] && exec 3<>"$src"
${p.jobControl}
${p.group}"$@" < "$src" > "$D/out" 2> "$D/err" 3<&- &
c=$!
echo $c > "$D/pid.tmp"; mv "$D/pid.tmp" "$D/pid"
wait $c; echo $? > "$D/exit.tmp"; mv "$D/exit.tmp" "$D/exit"
[ -p "$src" ] || rm -f "$src"
`;

const COLLECT = `find "$R/p" "$R/t" -mindepth 2 -maxdepth 2 -name exit -mmin +60 2>/dev/null | while read -r x; do rm -rf "\${x%/exit}"; done
`;

const start = (p: Platform) => `${PRELUDE}W=$1 id=$2 cwd=$3; shift 3
${COLLECT}D=$R/p/$id
if ! mkdir "$D" 2>/dev/null; then say "scannot create $D"; exit 0; fi
: > "$D/out"; : > "$D/err"
if [ "$1" = - ]; then shift; mkfifo "$D/in"; src=$D/in; else src=$D/stdin; ${payloadInto(`"$src"`)}fi
${p.detach}/bin/sh -c "$W" alchemy "$D" "$cwd" "$src" "$@" </dev/null >/dev/null 2>&1 &
n=0
while [ ! -e "$D/pid" ] && [ ! -e "$D/fail" ] && [ $n -lt 200 ]; do sleep 0.05; n=$((n+1)); done
if [ -e "$D/pid" ]; then say ok
elif [ -e "$D/fail" ]; then say "s$(cat "$D/fail")"; rm -rf "$D"
else say "sthe process did not start within 10 seconds"; fi
`;

const write = `${PRELUDE}D=$R/p/$1; shift
[ -d "$D" ] || { say gone; exit 0; }
[ -e "$D/exit" ] && { say ok; exit 0; }
[ -p "$D/in" ] || { say "sthe process was started with stdin, which is closed"; exit 0; }
w=$(mktemp "$R/u/w.XXXXXX")
${payloadInto(`"$w"`)}cat "$w" 1<>"$D/in"; rm -f "$w"
say ok
`;

const kill = `${PRELUDE}D=$R/p/$1
[ -d "$D" ] || { say gone; exit 0; }
[ -e "$D/exit" ] || kill -$2 -$(cat "$D/pid") 2>/dev/null
say ok
`;

const follow = `${PRELUDE}D=$R/$1 f=$2 o=$3 e=$4
[ -d "$D" ] || exit 0
echo $$ > "$D/f-$f"
b=
if [ -e "$D/log" ]; then tail -c +$((o+1)) -f "$D/log" & a=$!
else tail -c +$((o+1)) -f "$D/out" & a=$!; tail -c +$((e+1)) -f "$D/err" >&2 & b=$!; fi
m=$$
( while kill -0 $m 2>/dev/null; do sleep 1; done; kill $a $b 2>/dev/null ) </dev/null >/dev/null 2>&1 &
trap 'kill $a $b 2>/dev/null; rm -f "$D/f-$f"; exit 0' TERM HUP INT
n=0
while [ ! -e "$D/exit" ] && [ $n -lt ${FOLLOW_POLLS} ]; do sleep 0.2; n=$((n+1)); done
kill $a $b 2>/dev/null; rm -f "$D/f-$f"
`;

const unfollow = `${PRELUDE}f=$R/$1/f-$2
[ -e "$f" ] && kill $(cat "$f") 2>/dev/null
say ok
`;

const status = `${PRELUDE}D=$R/$1 o=$3 e=$4
[ -d "$D" ] || { say gone; exit 0; }
alive() { [ ! -e "$D/wrapper" ] || kill -0 "$(cat "$D/wrapper")" 2>/dev/null; }
if [ "$2" = wait ]; then
  n=0; while [ ! -e "$D/exit" ] && [ $n -lt ${FOLLOW_POLLS} ] && alive; do sleep 0.2; n=$((n+1)); done
fi
x=; [ -e "$D/exit" ] && x=$(cat "$D/exit")
if [ "$2" = drain ]; then
  if [ -e "$D/log" ]; then tail -c +$((o+1)) "$D/log"
  else tail -c +$((o+1)) "$D/out"; tail -c +$((e+1)) "$D/err" >&2; fi
fi
if [ -n "$x" ]; then say "x$x"; elif alive; then say running; else say lost; fi
`;

const fileFailure = `fail() {
  if [ ! -e "$1" ] && [ ! -L "$1" ]; then r=NotFound
  elif [ -n "$2" ] && [ -d "$1" ]; then r=BadResource
  elif [ -n "$3" ] && [ ! -d "$1" ]; then r=BadResource
  else r=PermissionDenied; fi
  say "f$r $4"; exit 0
}
`;

const read = `${PRELUDE}${fileFailure}p=$1
[ -e "$p" ] || fail "$p" "" "" "no such file"
[ -d "$p" ] && fail "$p" d "" "is a directory"
[ -r "$p" ] || fail "$p" "" "" "permission denied"
cat -- "$p" || fail "$p" "" "" "cannot read"
say ok
`;

const writeFile = `${PRELUDE}${fileFailure}p=$1 a=$2; shift 2
d=$(dirname -- "$p")
m=$(mkdir -p -- "$d" 2>&1) || fail "$d" "" x "$m"
[ -d "$p" ] && fail "$p" d "" "is a directory"
w=$(mktemp "$R/u/f.XXXXXX")
${payloadInto(`"$w"`)}if [ "$a" = a ]; then m=$(cat "$w" 2>&1 >> "$p"); else m=$(cat "$w" 2>&1 > "$p"); fi || { rm -f "$w"; fail "$p" "" "" "$m"; }
rm -f "$w"
say ok
`;

const upload = `${PRELUDE}u=$1; shift
c=$1; shift
while [ "$c" -gt 0 ]; do printf %s "$1" >> "$R/u/$u.b64"; shift; c=$((c-1)); done
if [ "$1" = last ]; then base64 -d < "$R/u/$u.b64" > "$R/u/$u"; rm -f "$R/u/$u.b64"; fi
say ok
`;

const entry = `entry() {
  if [ -d "$1" ]; then printf 'directory\\t\\t%s\\0' "$1"
  elif [ -f "$1" ]; then s=$(wc -c < "$1" 2>/dev/null) && printf 'file\\t%s\\t%s\\0' $((s)) "$1" || printf 'file\\t\\t%s\\0' "$1"
  else printf 'other\\t\\t%s\\0' "$1"; fi
}
`;

const list = `${PRELUDE}${fileFailure}${entry}p=$1
[ -e "$p" ] || fail "$p" "" "" "no such directory"
[ -d "$p" ] || fail "$p" "" x "not a directory"
[ -r "$p" ] && [ -x "$p" ] || fail "$p" "" "" "permission denied"
case "$p" in */) q=$p ;; *) q=$p/ ;; esac
for f in "$q"* "$q".[!.]* "$q"..?*; do
  [ -e "$f" ] || [ -L "$f" ] || continue
  entry "$f"
done
say ok
`;

const stat = `${PRELUDE}${fileFailure}${entry}p=$1
[ -e "$p" ] || [ -L "$p" ] || fail "$p" "" "" "no such file"
entry "$p"
say ok
`;

const remove = `${PRELUDE}${fileFailure}p=$1
m=$(rm -rf -- "$p" 2>&1) || fail "$p" "" "" "$m"
say ok
`;

const makeDir = `${PRELUDE}${fileFailure}p=$1
m=$(mkdir -p -- "$p" 2>&1) || fail "$p" "" x "$m"
say ok
`;

const terminal = `D=$1 cwd=$2; shift 2
echo $$ > "$D/wrapper"
n=0; while [ ! -e "$D/ready" ] && [ $n -lt 100 ]; do sleep 0.05; n=$((n+1)); done
export TERM=xterm-256color
e=$1; shift
while [ "$e" -gt 0 ]; do export "$1"; shift; e=$((e-1)); done
k=$1; shift
cd "$cwd" || exit 1
if [ "$k" = sh ]; then /bin/sh -c "$1"; elif [ -x /bin/bash ]; then /bin/bash; else /bin/sh; fi
echo $? > "$D/exit.tmp"; mv "$D/exit.tmp" "$D/exit"
`;

const tmux = (p: Platform) => `T=${p.tmux}
S=$R/tmux
`;

const openTerminal = (p: Platform) => `${PRELUDE}${tmux(p)}W=$1 id=$2 c=$3 r=$4 cwd=$5; shift 5
${COLLECT}D=$R/t/$id
if ! mkdir "$D" 2>/dev/null; then say "scannot create $D"; exit 0; fi
: > "$D/log"
if ! m=$("$T" -f /dev/null -S "$S" new-session -d -s "$id" -x "$c" -y "$r" /bin/sh -c "$W" alchemy "$D" "$cwd" "$@" 2>&1); then
  rm -rf "$D"; say "s$m"; exit 0
fi
"$T" -S "$S" pipe-pane -t "=$id:" -o "cat >> '$D/log'"
: > "$D/ready"
say ok
`;

const typeKeys = (p: Platform) => `${PRELUDE}${tmux(p)}D=$R/t/$1 id=$1; shift
[ -d "$D" ] || { say gone; exit 0; }
[ -e "$D/exit" ] && { say ok; exit 0; }
m=$("$T" -S "$S" send-keys -t "=$id:" -H "$@" 2>&1) || { [ -e "$D/exit" ] && say ok || say "s$m"; exit 0; }
say ok
`;

const resize = (p: Platform) => `${PRELUDE}${tmux(p)}D=$R/t/$1
[ -d "$D" ] || { say gone; exit 0; }
[ -e "$D/exit" ] && { say ok; exit 0; }
m=$("$T" -S "$S" resize-window -t "=$1:" -x "$2" -y "$3" 2>&1) || { [ -e "$D/exit" ] && say ok || say "s$m"; exit 0; }
say ok
`;

const reaper = (p: Platform) => `K=$1
echo $$ > "$K/pid"
while :; do
  while [ "$(date +%s)" -lt "$(cat "$K/until")" ]; do sleep 15; done
  "${p.boxctl}" task clear-mark ${KEEP_ALIVE_MARKER} >/dev/null 2>&1
  rm -f "$K/pid"
  [ "$(date +%s)" -lt "$(cat "$K/until")" ] || exit 0
  echo $$ > "$K/pid"
  "${p.boxctl}" task mark ${KEEP_ALIVE_MARKER} >/dev/null 2>&1
done
`;

const touch = (p: Platform) => `${PRELUDE}K=$R/k
n=0
until m=$("${p.boxctl}" task mark ${KEEP_ALIVE_MARKER} 2>&1 >/dev/null); do
  n=$((n+1)); [ $n -lt 16 ] || { say "s$m"; exit 0; }; sleep 0.5
done
echo $(( $(date +%s) + ${KEEP_ALIVE_HOLD_SECONDS} )) > "$K/until.tmp"; mv "$K/until.tmp" "$K/until"
if [ -e "$K/pid" ] && kill -0 "$(cat "$K/pid")" 2>/dev/null; then :
else ${p.detach}/bin/sh -c "$1" alchemy "$K" </dev/null >/dev/null 2>&1 & fi
say ok
`;

const ping = `${PRELUDE}say ok
`;

/** A RunCommand request: the script runs as the devbox user, with `args` as its arguments. */
export type DevboxCommand = Pick<RunCommandSyncRequest, "targetContainerName" | "command">;

const request = (os: DevboxOs, script: string, nonce: string, args: ReadonlyArray<string>) => {
  const platform = PLATFORMS[os];
  return {
    ...(platform.container === undefined ? {} : { targetContainerName: platform.container }),
    command: { command: ["/bin/sh", "-c", platform.enter, "alchemy", script, nonce, ...args] },
  } satisfies DevboxCommand;
};

const chunked = (b64: string) => {
  const parts: string[] = [];
  for (let at = 0; at < b64.length; at += ARG_CHUNK) parts.push(b64.slice(at, at + ARG_CHUNK));
  return parts;
};

/** How a script gets bytes: none, inline as base64, or a file an upload left. */
export type Payload =
  | { readonly kind: "none" }
  | { readonly kind: "inline"; readonly b64: string }
  | { readonly kind: "upload"; readonly id: string };

const payloadArgs = (payload: Payload): string[] => {
  switch (payload.kind) {
    case "none":
      return ["-"];
    case "inline": {
      const parts = chunked(payload.b64);
      return ["i", `${parts.length}`, ...parts];
    }
    case "upload":
      return ["f", payload.id];
  }
};

/** A command and what it runs with. */
export interface CommandSpec {
  readonly command: string | readonly [string, ...string[]];
  readonly cwd: string | undefined;
  readonly env: Readonly<Record<string, string>> | undefined;
}

const commandArgs = (spec: Pick<CommandSpec, "command" | "env">) => {
  const env = Object.entries(spec.env ?? {}).map(([name, value]) => `${name}=${value}`);
  return [
    `${env.length}`,
    ...env,
    ...(typeof spec.command === "string" ? ["sh", spec.command] : ["argv", ...spec.command]),
  ];
};

const seconds = (millis: number) => (millis / 1000).toFixed(3);

/** Runs a command to completion. Status `x<code>`, `t` (timed out) or `s<message>`. */
export const execCommand = (
  os: DevboxOs,
  nonce: string,
  spec: CommandSpec & { readonly timeoutMillis: number | undefined; readonly stdin: Payload },
) =>
  request(os, exec(PLATFORMS[os]), nonce, [
    spec.cwd ?? workspaceOf(os),
    spec.timeoutMillis === undefined ? "" : seconds(spec.timeoutMillis),
    ...(spec.stdin.kind === "none" ? ["i", "0"] : payloadArgs(spec.stdin)),
    ...commandArgs(spec),
  ]);

/** Starts a process that outlives the call. Status `ok` or `s<message>`. */
export const startCommand = (
  os: DevboxOs,
  nonce: string,
  id: string,
  spec: CommandSpec & { readonly stdin: Payload },
) =>
  request(os, start(PLATFORMS[os]), nonce, [
    run(PLATFORMS[os]),
    id,
    spec.cwd ?? workspaceOf(os),
    ...payloadArgs(spec.stdin),
    ...commandArgs(spec),
  ]);

/** Appends to a process's stdin. Status `ok`, `gone` or `s<message>`. */
export const writeCommand = (os: DevboxOs, nonce: string, id: string, b64: string) =>
  request(os, write, nonce, [id, ...payloadArgs({ kind: "inline", b64 })]);

/** Signals a process's group. Status `ok` or `gone`. */
export const killCommand = (os: DevboxOs, nonce: string, id: string, signal: "TERM" | "KILL") =>
  request(os, kill, nonce, [id, signal]);

/** Where a followed process or terminal keeps its state, under the user's state directory. */
export type FollowTarget = `p/${string}` | `t/${string}`;

/**
 * Streams a process's stdout and stderr, or a terminal's output, from byte
 * offsets until it exits or {@link FOLLOW_POLLS} polls pass. It prints no
 * status: the client asks {@link statusCommand} once it ends.
 */
export const followCommand = (
  os: DevboxOs,
  nonce: string,
  target: FollowTarget,
  follower: string,
  offsets: readonly [number, number],
) => request(os, follow, nonce, [target, follower, `${offsets[0]}`, `${offsets[1]}`]);

/** Ends a follower whose client went away. */
export const unfollowCommand = (
  os: DevboxOs,
  nonce: string,
  target: FollowTarget,
  follower: string,
) => request(os, unfollow, nonce, [target, follower]);

/**
 * Reports a process or terminal: `x<code>`, `running`, `lost` or `gone`.
 * `drain` first prints what was written after the offsets; `wait` first
 * waits up to {@link FOLLOW_POLLS} polls for it to exit.
 */
export const statusCommand = (
  os: DevboxOs,
  nonce: string,
  target: FollowTarget,
  mode: "drain" | "wait",
  offsets: readonly [number, number] = [0, 0],
) => request(os, status, nonce, [target, mode, `${offsets[0]}`, `${offsets[1]}`]);

export const readFileCommand = (os: DevboxOs, nonce: string, path: string) =>
  request(os, read, nonce, [path]);

export const writeFileCommand = (
  os: DevboxOs,
  nonce: string,
  path: string,
  append: boolean,
  payload: Payload,
) => request(os, writeFile, nonce, [path, append ? "a" : "w", ...payloadArgs(payload)]);

/** Adds base64 to an upload; the `last` part decodes it into a file a later script consumes. */
export const uploadCommand = (
  os: DevboxOs,
  nonce: string,
  id: string,
  b64: string,
  last: boolean,
) => {
  const parts = chunked(b64);
  return request(os, upload, nonce, [id, `${parts.length}`, ...parts, last ? "last" : "more"]);
};

/** NUL-separated `type\tsize\tpath` entries. */
export const listCommand = (os: DevboxOs, nonce: string, path: string) =>
  request(os, list, nonce, [path]);

export const statCommand = (os: DevboxOs, nonce: string, path: string) =>
  request(os, stat, nonce, [path]);

export const removeCommand = (os: DevboxOs, nonce: string, path: string) =>
  request(os, remove, nonce, [path]);

export const makeDirCommand = (os: DevboxOs, nonce: string, path: string) =>
  request(os, makeDir, nonce, [path]);

/** Opens a tmux session whose output is appended to a log. */
export const openTerminalCommand = (
  os: DevboxOs,
  nonce: string,
  id: string,
  size: { readonly cols: number; readonly rows: number },
  spec: Omit<CommandSpec, "command"> & { readonly command: string | undefined },
) => {
  const env = Object.entries(spec.env ?? {}).map(([name, value]) => `${name}=${value}`);
  return request(os, openTerminal(PLATFORMS[os]), nonce, [
    terminal,
    id,
    `${size.cols}`,
    `${size.rows}`,
    spec.cwd ?? workspaceOf(os),
    `${env.length}`,
    ...env,
    ...(spec.command === undefined ? ["shell"] : ["sh", spec.command]),
  ]);
};

/** Types bytes into a terminal. */
export const typeCommand = (os: DevboxOs, nonce: string, id: string, bytes: Uint8Array) =>
  request(os, typeKeys(PLATFORMS[os]), nonce, [
    id,
    ...Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")),
  ]);

export const resizeCommand = (
  os: DevboxOs,
  nonce: string,
  id: string,
  size: { readonly cols: number; readonly rows: number },
) => request(os, resize(PLATFORMS[os]), nonce, [id, `${size.cols}`, `${size.rows}`]);

/**
 * Holds the {@link KEEP_ALIVE_MARKER} task marker for
 * {@link KEEP_ALIVE_HOLD_SECONDS} from now, and starts the reaper that
 * clears it once that passes with no other touch.
 */
export const touchCommand = (os: DevboxOs, nonce: string) =>
  request(os, touch(PLATFORMS[os]), nonce, [reaper(PLATFORMS[os])]);

export const pingCommand = (os: DevboxOs, nonce: string) => request(os, ping, nonce, []);

/** A script's reply: what it wrote before its status, and the status. */
export interface Reply {
  readonly stderr: Uint8Array;
  readonly status: string;
}

/** Splits a script's status from its stderr; `undefined` when the script never ended. */
export const replyOf = (stderr: Uint8Array, nonce: string): Reply | undefined => {
  const marker = new TextEncoder().encode(nonce);
  for (let at = stderr.length - marker.length; at >= 0; at--) {
    let found = true;
    for (let i = 0; i < marker.length; i++) {
      if (stderr[at + i] !== marker[i]) {
        found = false;
        break;
      }
    }
    if (found) {
      return {
        stderr: stderr.subarray(0, at),
        status: new TextDecoder().decode(stderr.subarray(at + marker.length)),
      };
    }
  }
  return undefined;
};
