import { spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Measurement {
  readonly row: string;
  readonly side: "main" | "vp";
  readonly label: string;
  readonly wallSeconds: number;
  readonly commandPeakGb: number;
  readonly largestProcessGb: number;
  readonly exitCode: number;
  readonly oomKills: number;
  readonly cacheHit?: string;
}

const TIMEOUT_MINUTES = 45;
const SAMPLE_MILLISECONDS = 250;

const required = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};

const [row, label, command, ...args] = process.argv.slice(2);
if (row === undefined || label === undefined || command === undefined) {
  throw new Error("usage: measure.ts <row> <label> <command> [args...]");
}
const side = required("MEASURE_SIDE");
if (side !== "main" && side !== "vp") throw new Error(`MEASURE_SIDE is ${side}, not main or vp`);
const summary = required("GITHUB_STEP_SUMMARY");
const records = join(required("RUNNER_TEMP"), "measurements.jsonl");

const oomKills = () => {
  const line = readFileSync("/proc/vmstat", "utf8")
    .split("\n")
    .find((entry) => entry.startsWith("oom_kill "));
  if (line === undefined) throw new Error("oom_kill is missing from /proc/vmstat");
  return Number(line.slice("oom_kill ".length));
};

const containerMemoryGb = () => {
  const stat = readFileSync("/sys/fs/cgroup/memory.stat", "utf8").split("\n");
  const bytes = (name: string) => {
    const line = stat.find((entry) => entry.startsWith(`${name} `));
    if (line === undefined) throw new Error(`${name} is missing from memory.stat`);
    return Number(line.slice(name.length + 1));
  };
  return (bytes("anon") + bytes("shmem")) / 1024 ** 3;
};

const oomKillsBefore = oomKills();
const memoryAtStart = containerMemoryGb();
let memoryPeak = memoryAtStart;
const sampler = setInterval(() => {
  memoryPeak = Math.max(memoryPeak, containerMemoryGb());
}, SAMPLE_MILLISECONDS);
const report = join(mkdtempSync(join(tmpdir(), "measure-")), "time.txt");
const started = performance.now();
const child = spawn(
  "/usr/bin/time",
  ["-v", "-o", report, "timeout", "--kill-after=30", `${TIMEOUT_MINUTES}m`, command, ...args],
  {
    stdio: ["inherit", "pipe", "pipe"],
  },
);
let tail = "";
child.stdout.on("data", (chunk: Buffer) => {
  process.stdout.write(chunk);
  tail = (tail + chunk.toString()).slice(-4096);
});
child.stderr.on("data", (chunk: Buffer) => {
  process.stderr.write(chunk);
  tail = (tail + chunk.toString()).slice(-4096);
});
const exitCode = await new Promise<number>((resolve, reject) => {
  child.on("error", reject);
  child.on("close", (code) => resolve(code ?? 1));
});
const wallSeconds = (performance.now() - started) / 1000;
clearInterval(sampler);
const commandPeakGb = Math.max(memoryPeak, containerMemoryGb()) - memoryAtStart;

const peakLine = readFileSync(report, "utf8")
  .split("\n")
  .find((entry) => entry.includes("Maximum resident set size"));
if (peakLine === undefined) throw new Error(`Maximum resident set size is missing from ${report}`);
const largestProcessGb = Number(peakLine.slice(peakLine.lastIndexOf(": ") + 2)) / 1024 / 1024;

const cacheHit = /vp run: (\d+\/\d+ cache hit \([^)]*\))/.exec(tail)?.[1];
const measurement: Measurement = {
  row,
  side,
  label,
  wallSeconds,
  commandPeakGb,
  largestProcessGb,
  exitCode,
  oomKills: oomKills() - oomKillsBefore,
  ...(cacheHit === undefined ? {} : { cacheHit }),
};
appendFileSync(records, `${JSON.stringify(measurement)}\n`);
appendFileSync(
  summary,
  `- **${side}, ${label}**: ${wallSeconds.toFixed(1)}s wall, ${commandPeakGb.toFixed(2)} GB peak for the whole command (sampled), ${largestProcessGb.toFixed(2)} GB largest process, exit ${exitCode}, ${measurement.oomKills} processes killed for memory\n`,
);
process.exit(exitCode);
