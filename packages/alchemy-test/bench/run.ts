import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const repo = path.resolve(import.meta.dirname, "../../..");
const at = path.join(repo, "packages/alchemy-test");
const core = path.join(repo, "packages/alchemy");
const integration = path.join(repo, "packages/integration-tests");
const smoke = process.argv.includes("--smoke");
const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);
const out = path.join(repo, ".bench");
const runs = smoke ? 1 : 3;

const config = path.join(at, "bench/vitest.config.ts");
const vitestEntry = path.join(at, "node_modules/vitest/vitest.mjs");
const vpEntry = path.join(at, "bench/vp.mjs");
const engineEntry = path.join(at, "bin/alchemy-test.ts");
const bunAggregate = path.join(at, "bench/aggregate.test.ts");

interface Config {
  readonly suite: "core" | "aws collection";
  readonly name: string;
  readonly cwd: string;
  readonly cmd: ReadonlyArray<string>;
  readonly env?: Record<string, string>;
}

const coreDirs = smoke ? ["test/Util", "test/State"] : ["test"];
const awsDirs = smoke ? ["test/AWS/S3"] : ["test/AWS"];
const globs = (dirs: ReadonlyArray<string>) => dirs.map((dir) => `${dir}/**/*.test.ts`).join(",");

const vitest = (runtime: "node" | "bun", entry: "vitest" | "vp"): Array<string> => {
  const args = ["--config", config];
  const launcher = runtime === "bun" ? ["bun", "--bun"] : ["node"];
  return entry === "vp"
    ? [...launcher, vpEntry, "test", ...args]
    : [...launcher, vitestEntry, "run", ...args];
};

const stock = (root: string, dirs: ReadonlyArray<string>) => ({
  P_ROOT: root,
  P_INCLUDE: globs(dirs),
});
const oneWorker = (root: string, dirs: ReadonlyArray<string>) => ({
  P_ROOT: root,
  P_AGG: "1",
  P_AGG_DIRS: dirs.join(","),
  P_INCLUDE: "test/__all__.agg.ts",
  P_WORKERS: "1",
  P_CONCURRENCY: "32",
});
const bunTest = (concurrent: boolean): Array<string> => [
  "bun",
  "test",
  "--timeout",
  "120000",
  ...(concurrent ? ["--max-concurrency", "32"] : []),
  bunAggregate,
];

const configs: Array<Config> = [
  {
    suite: "core",
    name: "alchemy-test engine on Bun (today)",
    cwd: core,
    cmd: ["bun", engineEntry, ...coreDirs, "--retry", "0"],
  },
  {
    suite: "core",
    name: "vitest on Node, stock threads",
    cwd: core,
    cmd: vitest("node", "vitest"),
    env: stock(core, coreDirs),
  },
  {
    suite: "core",
    name: "vitest on Node, one worker (threads), 32 files in flight",
    cwd: core,
    cmd: vitest("node", "vitest"),
    env: oneWorker(core, coreDirs),
  },
  {
    suite: "core",
    name: "vitest on Node, one worker (forks), 32 files in flight",
    cwd: core,
    cmd: vitest("node", "vitest"),
    env: { ...oneWorker(core, coreDirs), P_POOL: "forks" },
  },
  {
    suite: "core",
    name: "vp test on Node, one worker (threads), 32 files in flight",
    cwd: core,
    cmd: vitest("node", "vp"),
    env: { ...oneWorker(core, coreDirs), P_VITEST: "vite-plus/test" },
  },
  {
    suite: "core",
    name: "(a) vitest on Bun, one worker (threads), 32 files in flight",
    cwd: core,
    cmd: vitest("bun", "vitest"),
    env: oneWorker(core, coreDirs),
  },
  {
    suite: "core",
    name: "(a) vitest on Bun, one worker (forks), 32 files in flight",
    cwd: core,
    cmd: vitest("bun", "vitest"),
    env: { ...oneWorker(core, coreDirs), P_POOL: "forks" },
  },
  {
    suite: "core",
    name: "(a) vp test on Bun, one worker (forks), 32 files in flight",
    cwd: core,
    cmd: vitest("bun", "vp"),
    env: { ...oneWorker(core, coreDirs), P_VITEST: "vite-plus/test", P_POOL: "forks" },
  },
  {
    suite: "core",
    name: "(b) bun test, one file at a time",
    cwd: core,
    cmd: bunTest(false),
    env: { P_ROOT: core, P_AGG_DIRS: coreDirs.join(",") },
  },
  {
    suite: "core",
    name: "(b) bun test, every test concurrent, 32 in flight",
    cwd: core,
    cmd: bunTest(true),
    env: { P_ROOT: core, P_AGG_DIRS: coreDirs.join(","), P_BUN_CONCURRENT: "1" },
  },
  {
    suite: "aws collection",
    name: "alchemy-test engine on Bun (today)",
    cwd: integration,
    cmd: ["bun", engineEntry, ...awsDirs, "--dry-run"],
  },
  {
    suite: "aws collection",
    name: "vitest on Node, stock threads",
    cwd: integration,
    cmd: vitest("node", "vitest"),
    env: { ...stock(integration, awsDirs), P_COLLECT: "1" },
  },
  {
    suite: "aws collection",
    name: "vitest on Node, one worker (threads)",
    cwd: integration,
    cmd: vitest("node", "vitest"),
    env: { ...oneWorker(integration, awsDirs), P_COLLECT: "1" },
  },
  {
    suite: "aws collection",
    name: "vitest on Node, one worker (forks)",
    cwd: integration,
    cmd: vitest("node", "vitest"),
    env: { ...oneWorker(integration, awsDirs), P_COLLECT: "1", P_POOL: "forks" },
  },
  {
    suite: "aws collection",
    name: "(a) vitest on Bun, one worker (threads)",
    cwd: integration,
    cmd: vitest("bun", "vitest"),
    env: { ...oneWorker(integration, awsDirs), P_COLLECT: "1" },
  },
  {
    suite: "aws collection",
    name: "(a) vitest on Bun, one worker (forks)",
    cwd: integration,
    cmd: vitest("bun", "vitest"),
    env: { ...oneWorker(integration, awsDirs), P_COLLECT: "1", P_POOL: "forks" },
  },
  {
    suite: "aws collection",
    name: "(b) bun test",
    cwd: integration,
    cmd: bunTest(false),
    env: { P_ROOT: integration, P_AGG_DIRS: awsDirs.join(","), P_COLLECT: "1" },
  },
];

interface Result {
  readonly suite: string;
  readonly name: string;
  readonly run: number;
  readonly exit: number | null;
  readonly timedOut: boolean;
  readonly wallSeconds: number;
  readonly maxRssKb: number;
  readonly treeRssKb: number;
  readonly largest: string;
  readonly runtime: string;
  readonly counts: string;
  readonly log: string;
}

const descendants = (pid: number): { tree: number; largest: number; largestName: string } => {
  const rows = execFileSync("ps", ["-eo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/));
  const children = new Map<number, Array<number>>();
  const info = new Map<number, { rss: number; name: string }>();
  for (const [id, parent, rss, ...name] of rows) {
    info.set(Number(id), { rss: Number(rss), name: name.join(" ") });
    const list = children.get(Number(parent)) ?? [];
    list.push(Number(id));
    children.set(Number(parent), list);
  }
  let tree = 0;
  let largest = 0;
  let largestName = "";
  const stack = [pid];
  while (stack.length > 0) {
    const next = stack.pop() as number;
    const row = info.get(next);
    if (row !== undefined) {
      tree += row.rss;
      if (row.rss > largest) {
        largest = row.rss;
        largestName = row.name;
      }
    }
    stack.push(...(children.get(next) ?? []));
  }
  return { tree, largest, largestName };
};

const strip = (text: string): string => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");

const countsOf = (log: string): string => {
  const lines = strip(log).split("\n").slice(-400);
  const last = (pattern: RegExp): string | undefined => {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const match = pattern.exec(lines[index] as string);
      if (match) return match[1];
    }
    return undefined;
  };
  const parts: Array<string> = [];
  const add = (label: string, value: string | undefined) => {
    if (value !== undefined) parts.push(`${value} ${label}`);
  };
  add("failed", last(/(\d+) (?:failed|fail)\b/));
  add("passed", last(/(\d+) (?:passed|pass)\b/));
  add("skipped", last(/(\d+) (?:skipped|skip)\b/));
  add("found", last(/(\d+) found\b/));
  return parts.join(", ") || "no summary";
};

const slug = (text: string): string => text.replace(/[^a-z0-9]+/gi, "-").toLowerCase();

const execute = (item: Config, run: number, limit: number): Promise<Result> =>
  new Promise((resolve) => {
    const base = path.join(out, `${slug(item.suite)}--${slug(item.name)}--${run}`);
    const log = `${base}.log`;
    const timing = `${base}.time`;
    const mark = `${base}.runtime`;
    const stream = createWriteStream(log);
    const started = Date.now();
    const child = spawn(
      "/usr/bin/time",
      ["-v", "-o", timing, "timeout", "-k", "15", String(limit), ...item.cmd],
      {
        cwd: item.cwd,
        env: { ...process.env, ...item.env, P_MARK: mark, CI: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout.pipe(stream);
    child.stderr.pipe(stream);
    let tree = 0;
    let largest = 0;
    let largestName = "";
    const sampler = setInterval(() => {
      const sample = descendants(child.pid as number);
      if (sample.tree > tree) tree = sample.tree;
      if (sample.largest > largest) {
        largest = sample.largest;
        largestName = sample.largestName;
      }
    }, 200);
    child.on("close", (exit) => {
      clearInterval(sampler);
      stream.end();
      const report = existsSync(timing) ? readFileSync(timing, "utf8") : "";
      const maxRssKb = Number(/Maximum resident set size \(kbytes\): (\d+)/.exec(report)?.[1] ?? 0);
      const read = (role: string) =>
        existsSync(`${mark}.${role}`) ? readFileSync(`${mark}.${role}`, "utf8") : "?";
      const text = readFileSync(log, "utf8");
      resolve({
        suite: item.suite,
        name: item.name,
        run,
        exit,
        timedOut: exit === 124 || exit === 137,
        wallSeconds: (Date.now() - started) / 1000,
        maxRssKb,
        treeRssKb: tree,
        largest: largestName,
        runtime: item.cmd[1] === engineEntry ? "bun" : `${read("main")} / ${read("worker")}`,
        counts: countsOf(text),
        log,
      });
    });
  });

const gb = (kb: number): string => (kb / 1024 / 1024).toFixed(2);
const median = (values: ReadonlyArray<number>): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

const table = (results: ReadonlyArray<Result>): string => {
  const lines: Array<string> = [];
  for (const suite of ["core", "aws collection"]) {
    const rows = results.filter((result) => result.suite === suite);
    if (rows.length === 0) continue;
    lines.push(
      `### ${suite === "core" ? "Core suite (packages/alchemy)" : "AWS collection (packages/integration-tests/test/AWS)"}`,
      "",
      "| Configuration | Runs | Wall s (median; each) | Peak RSS GB, largest process, `time -v` (median; each) | Peak RSS GB, process tree | Runtime main / worker | Result |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const name of new Set(rows.map((row) => row.name))) {
      const group = rows.filter((row) => row.name === name);
      const status = group.map((row) => (row.timedOut ? "timeout" : `exit ${row.exit}`)).join(", ");
      lines.push(
        [
          "",
          name,
          String(group.length),
          `${median(group.map((row) => row.wallSeconds)).toFixed(1)} (${group.map((row) => row.wallSeconds.toFixed(1)).join(", ")})`,
          `${gb(median(group.map((row) => row.maxRssKb)))} (${group.map((row) => gb(row.maxRssKb)).join(", ")})`,
          `${gb(median(group.map((row) => row.treeRssKb)))} (${group[0]?.largest})`,
          group[0]?.runtime,
          `${group[group.length - 1]?.counts}; ${status}`,
          "",
        ].join(" | "),
      );
    }
    lines.push("");
  }
  return lines.join("\n");
};

mkdirSync(out, { recursive: true });
for (const dir of [core, integration]) {
  writeFileSync(path.join(dir, "test/__all__.agg.ts"), "export {};\n");
}

const version = (cmd: string, args: ReadonlyArray<string>): string =>
  execFileSync(cmd, args, { encoding: "utf8" }).trim();
const header = [
  `## Test runner memory${smoke ? " (smoke subset, one run each)" : ""}`,
  "",
  `Runner: ${os.cpus().length} CPUs, ${(os.totalmem() / 1024 ** 3).toFixed(0)} GB. Node ${version("node", ["--version"])}, Bun ${version("bun", ["--version"])}.`,
  "",
].join("\n");

const results: Array<Result> = [];
const limit = smoke ? 240 : 900;
for (const item of configs) {
  if (only !== undefined && !slug(`${item.suite} ${item.name}`).includes(slug(only))) continue;
  for (let run = 1; run <= runs; run += 1) {
    const result = await execute(item, run, limit);
    results.push(result);
    console.log(
      `[bench] ${item.suite} | ${item.name} | run ${run} | ${result.wallSeconds.toFixed(1)}s | ${gb(result.maxRssKb)} GB | exit ${result.exit} | ${result.runtime} | ${result.counts}`,
    );
    if (smoke || result.exit !== 0) {
      const tail = strip(readFileSync(result.log, "utf8")).split("\n").slice(-60).join("\n");
      console.log(`----- tail of ${path.basename(result.log)}\n${tail}\n-----`);
    }
    writeFileSync(path.join(out, "results.json"), JSON.stringify(results, null, 2));
    writeFileSync(path.join(out, "results.md"), header + table(results));
    if (result.timedOut) break;
  }
}

const summary = header + table(results);
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
