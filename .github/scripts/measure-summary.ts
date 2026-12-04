import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Measurement } from "./measure.ts";

const START = "<!-- perf-summary:start -->";
const END = "<!-- perf-summary:end -->";

const rows: ReadonlyArray<readonly [id: string, title: string, mainRow?: string]> = [
  ["install", "Install"],
  ["lint", "Format and lint"],
  ["typecheck", "Type-check"],
  ["build-cold", "Package build, cold"],
  ["build-second", "Package build, second run"],
  ["build-remote", "Package build, empty local cache, remote cache on", "build-cold"],
  ["test", "Package tests"],
  ["website", "Website build"],
  ["distilled-aws", "Distilled aws build"],
  ["distilled-aws-no-dts", "Distilled aws build, no declarations"],
  ["distilled-cloudflare", "Distilled cloudflare build"],
  ["distilled-cloudflare-no-dts", "Distilled cloudflare build, no declarations"],
];

const required = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};

const [directory] = process.argv.slice(2);
if (directory === undefined) throw new Error("usage: measure-summary.ts <artifacts directory>");
const repository = required("GITHUB_REPOSITORY");
const pullRequest = required("PULL_REQUEST");
const commit = required("HEAD_SHA");
const runUrl = `${required("GITHUB_SERVER_URL")}/${repository}/actions/runs/${required("GITHUB_RUN_ID")}`;

const measurements = readdirSync(directory, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".jsonl"))
  .flatMap((file) => readFileSync(join(directory, file), "utf8").split("\n"))
  .filter((line) => line !== "")
  .map((line): Measurement => JSON.parse(line));

const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

interface Cell {
  readonly wallSeconds: number;
  readonly peakRssGb: number;
  readonly failed: boolean;
  readonly ran: string;
  readonly cacheHit: string | undefined;
}

const cell = (row: string, side: Measurement["side"]): Cell | undefined => {
  const entries = measurements.filter((entry) => entry.row === row && entry.side === side);
  if (entries.length === 0) return undefined;
  const steps = [...Map.groupBy(entries, (entry) => entry.label)].map(([label, runs]) => {
    const cacheHit = runs.at(-1)?.cacheHit;
    return {
      wallSeconds: median(runs.map((run) => run.wallSeconds)),
      peakRssGb: median(runs.map((run) => run.peakRssGb)),
      failed: runs.some((run) => run.exitCode !== 0),
      cacheHit,
      ran:
        `\`${label}\`` +
        (runs.length > 1 ? ` (median of ${runs.length})` : "") +
        (cacheHit === undefined ? "" : ` (${cacheHit})`),
    };
  });
  return {
    wallSeconds: steps.reduce((total, step) => total + step.wallSeconds, 0),
    peakRssGb: Math.max(...steps.map((step) => step.peakRssGb)),
    failed: steps.some((step) => step.failed),
    ran: steps.map((step) => step.ran).join(", then "),
    cacheHit: steps.findLast((step) => step.cacheHit !== undefined)?.cacheHit,
  };
};

const duration = (seconds: number) =>
  seconds < 60
    ? `${seconds.toFixed(1)}s`
    : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;

const change = (before: number | undefined, after: number | undefined) => {
  if (before === undefined || after === undefined || before === 0) return "";
  const percent = ((after - before) / before) * 100;
  return `${percent > 0 ? "+" : ""}${percent.toFixed(0)}%`;
};

const time = (value: Cell | undefined) =>
  value === undefined
    ? "not measured"
    : `${duration(value.wallSeconds)}${value.failed ? " (failed)" : ""}`;

const memory = (value: Cell | undefined) =>
  value === undefined
    ? "not measured"
    : `${value.peakRssGb.toFixed(2)} GB${value.failed ? " (failed)" : ""}`;

const table = [
  "| | main | vp | Time change | main peak RSS | vp peak RSS | Memory change | vp cache |",
  "|---|---|---|---|---|---|---|---|",
  ...rows.map(([id, title, mainRow]) => {
    const main = cell(mainRow ?? id, "main");
    const vp = cell(id, "vp");
    return `| ${title} | ${time(main)} | ${time(vp)} | ${change(main?.wallSeconds, vp?.wallSeconds)} | ${memory(main)} | ${memory(vp)} | ${change(main?.peakRssGb, vp?.peakRssGb)} | ${vp?.cacheHit ?? ""} |`;
  }),
];

const commands = rows.flatMap(([id, title, mainRow]) => {
  const main = cell(mainRow ?? id, "main");
  const vp = cell(id, "vp");
  if (main === undefined && vp === undefined) return [];
  return [`- **${title}**: main ran ${main?.ran ?? "nothing"}; vp ran ${vp?.ran ?? "nothing"}.`];
});

interface Run {
  readonly status: string;
  readonly conclusion: string;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly url: string;
}

const latestRun = (workflow: string, ...filter: ReadonlyArray<string>): Run | undefined => {
  const output = execFileSync(
    "gh",
    [
      "run",
      "list",
      "--repo",
      repository,
      "--workflow",
      workflow,
      ...filter,
      "--limit",
      "1",
      "--json",
      "status,conclusion,startedAt,updatedAt,url",
    ],
    { encoding: "utf8" },
  );
  const [run]: ReadonlyArray<Run> = JSON.parse(output);
  return run;
};

const workflowTime = (run: Run | undefined) => {
  if (run === undefined) return "no run found";
  if (run.status !== "completed") return `[still running](${run.url})`;
  const seconds = (Date.parse(run.updatedAt) - Date.parse(run.startedAt)) / 1000;
  return `[${duration(seconds)}, ${run.conclusion}](${run.url})`;
};

const section = [
  START,
  "### Performance against main",
  "",
  ...table,
  "",
  "Peak RSS is the largest single process, as `/usr/bin/time -v` reports it. Every row ran on `nscloud-ubuntu-24.04-amd64-16x32`. A row with several commands adds their times and takes the largest peak. The remote cache is off in every vp row except the one that names it. The distilled rows build this pull request's distilled checkout with both tools.",
  "",
  `Whole workflow: main's \`Check\` took ${workflowTime(latestRun("check.yml", "--branch", "main", "--status", "success"))}; this pull request's \`CI\` took ${workflowTime(latestRun("ci.yml", "--commit", commit))}.`,
  "",
  "<details><summary>What each row ran</summary>",
  "",
  ...commands,
  "",
  "</details>",
  "",
  `Measured at ${commit} in [this run](${runUrl}).`,
  END,
].join("\n");

appendFileSync(required("GITHUB_STEP_SUMMARY"), `${section}\n`);

const body: string = JSON.parse(
  execFileSync("gh", ["pr", "view", pullRequest, "--repo", repository, "--json", "body"], {
    encoding: "utf8",
  }),
).body;

const start = body.indexOf(START);
const end = body.indexOf(END);
const sessionLink = body.lastIndexOf("https://claude.ai/code/session_");
const updated =
  start !== -1 && end !== -1
    ? body.slice(0, start) + section + body.slice(end + END.length)
    : sessionLink !== -1
      ? `${body.slice(0, sessionLink)}${section}\n\n${body.slice(sessionLink)}`
      : `${body}\n\n${section}\n`;

const bodyFile = join(required("RUNNER_TEMP"), "pull-request-body.md");
writeFileSync(bodyFile, updated);
execFileSync("gh", ["pr", "edit", pullRequest, "--repo", repository, "--body-file", bodyFile], {
  stdio: "inherit",
});
