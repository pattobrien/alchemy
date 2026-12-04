import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [label, command, ...args] = process.argv.slice(2);
if (label === undefined || command === undefined) {
  throw new Error("usage: measure.ts <label> <command> [args...]");
}
const summary = process.env.GITHUB_STEP_SUMMARY;
if (summary === undefined) {
  throw new Error("GITHUB_STEP_SUMMARY is not set");
}

const report = join(mkdtempSync(join(tmpdir(), "measure-")), "time.txt");
const { status, error } = spawnSync("/usr/bin/time", ["-v", "-o", report, command, ...args], {
  stdio: "inherit",
});
if (error !== undefined) throw error;

const field = (name: string) => {
  const line = readFileSync(report, "utf8")
    .split("\n")
    .find((entry) => entry.includes(name));
  if (line === undefined) throw new Error(`${name} is missing from ${report}`);
  return line.slice(line.lastIndexOf(": ") + 2);
};

const wall = field("Elapsed (wall clock) time");
const peak = (Number(field("Maximum resident set size")) / 1024 / 1024).toFixed(2);
appendFileSync(
  summary,
  `- **${label}**: ${wall} wall, ${peak} GB peak RSS of the largest process, exit ${status}\n`,
);
process.exit(status ?? 1);
