import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Measurement } from "./measure.ts";

const START = "<!-- perf-summary:start -->";
const END = "<!-- perf-summary:end -->";

interface Row {
  readonly title: string;
  readonly main: ReadonlyArray<string>;
  readonly vp: ReadonlyArray<string>;
}

const rows: ReadonlyArray<Row> = [
  { title: "Install", main: ["install"], vp: ["install"] },
  { title: "Format", main: ["fmt"], vp: ["fmt"] },
  { title: "Lint, type-aware", main: ["lint"], vp: ["lint"] },
  { title: "Lint, JS-plugin rules", main: ["lint-js"], vp: ["lint-js"] },
  { title: "Provider type tests", main: ["lint-providers"], vp: [] },
  { title: "Type-check", main: ["typecheck"], vp: ["build-cold", "typecheck"] },
  {
    title: "Lint task, built packages",
    main: ["fmt", "lint-providers", "lint", "lint-js"],
    vp: ["lint-task"],
  },
  { title: "Type-check task, built packages", main: ["typecheck"], vp: ["typecheck-task"] },
  { title: "Package build, cold", main: ["build-cold"], vp: ["build-cold"] },
  { title: "Package build, second run", main: ["build-second"], vp: ["build-second"] },
  {
    title: "Package build, empty local cache, remote cache on",
    main: ["build-cold"],
    vp: ["build-remote"],
  },
  { title: "Package tests", main: ["test"], vp: ["test"] },
  { title: "Website build", main: ["website"], vp: ["website"] },
  { title: "Distilled aws build", main: ["distilled-aws"], vp: ["distilled-aws"] },
  {
    title: "Distilled cloudflare build",
    main: ["distilled-cloudflare"],
    vp: ["distilled-cloudflare"],
  },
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

type Outcome = "passed" | "failed" | "timed out" | "killed for memory";

const outcomeOf = (runs: ReadonlyArray<Measurement>): Outcome =>
  runs.some((run) => run.oomKills > 0)
    ? "killed for memory"
    : runs.some((run) => run.exitCode === 124)
      ? "timed out"
      : runs.some((run) => run.exitCode !== 0)
        ? "failed"
        : "passed";

const worst = (outcomes: ReadonlyArray<Outcome>): Outcome =>
  (["killed for memory", "timed out", "failed"] as const).find((outcome) =>
    outcomes.includes(outcome),
  ) ?? "passed";

interface Cell {
  readonly wallSeconds: number;
  readonly commandPeakGb: number;
  readonly largestProcessGb: number;
  readonly outcome: Outcome;
  readonly ran: string;
  readonly cacheHit: string | undefined;
}

const cell = (ids: ReadonlyArray<string>, side: Measurement["side"]): Cell | undefined => {
  const entries = ids.flatMap((id) =>
    measurements.filter((entry) => entry.row === id && entry.side === side),
  );
  if (entries.length === 0) return undefined;
  const steps = [...Map.groupBy(entries, (entry) => `${entry.row} ${entry.label}`).values()].map(
    (runs) => {
      const cacheHit = runs.at(-1)?.cacheHit;
      return {
        wallSeconds: median(runs.map((run) => run.wallSeconds)),
        commandPeakGb: median(runs.map((run) => run.commandPeakGb)),
        largestProcessGb: median(runs.map((run) => run.largestProcessGb)),
        outcome: outcomeOf(runs),
        cacheHit,
        ran:
          `\`${runs[0]?.label}\`` +
          (runs.length > 1 ? ` (median of ${runs.length})` : "") +
          (cacheHit === undefined ? "" : ` (${cacheHit})`),
      };
    },
  );
  return {
    wallSeconds: steps.reduce((total, step) => total + step.wallSeconds, 0),
    commandPeakGb: Math.max(...steps.map((step) => step.commandPeakGb)),
    largestProcessGb: Math.max(...steps.map((step) => step.largestProcessGb)),
    outcome: worst(steps.map((step) => step.outcome)),
    ran: steps.map((step) => step.ran).join(", then "),
    cacheHit: steps.findLast((step) => step.cacheHit !== undefined)?.cacheHit,
  };
};

const duration = (seconds: number) =>
  seconds < 60
    ? `${seconds.toFixed(1)}s`
    : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;

const change = (main: Cell | undefined, vp: Cell | undefined, value: (cell: Cell) => number) => {
  if (main?.outcome !== "passed" || vp?.outcome !== "passed") return "";
  const percent = ((value(vp) - value(main)) / value(main)) * 100;
  return `${percent > 0 ? "+" : ""}${percent.toFixed(0)}%`;
};

const time = (value: Cell | undefined) =>
  value === undefined
    ? "not measured"
    : `${duration(value.wallSeconds)}${value.outcome === "passed" ? "" : ` (${value.outcome})`}`;

const memory = (value: Cell | undefined) =>
  value === undefined
    ? "not measured"
    : `${value.commandPeakGb.toFixed(2)} GB${value.outcome === "passed" ? "" : ` (${value.outcome})`}`;

const largest = (value: Cell | undefined) =>
  value === undefined ? "not measured" : `${value.largestProcessGb.toFixed(2)} GB`;

const table = [
  "| | main | vp | Time change | main peak memory | vp peak memory | Memory change | main largest process | vp largest process | vp cache |",
  "|---|---|---|---|---|---|---|---|---|---|",
  ...rows.map((row) => {
    const main = cell(row.main, "main");
    const vp = cell(row.vp, "vp");
    return `| ${row.title} | ${time(main)} | ${time(vp)} | ${change(main, vp, (cell) => cell.wallSeconds)} | ${memory(main)} | ${memory(vp)} | ${change(main, vp, (cell) => cell.commandPeakGb)} | ${largest(main)} | ${largest(vp)} | ${vp?.cacheHit ?? ""} |`;
  }),
];

const commands = rows.flatMap((row) => {
  const main = cell(row.main, "main");
  const vp = cell(row.vp, "vp");
  if (main === undefined && vp === undefined) return [];
  return [
    `- **${row.title}**: main ran ${main?.ran ?? "nothing"}; vp ran ${vp?.ran ?? "nothing"}.`,
  ];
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
  "Peak memory is for the whole command: the job container's anonymous and shared memory, read from its cgroup's `memory.stat` every 250 ms, above what was in use when the command started. The runner mounts its cgroup read-only and runs no systemd, so a command cannot have a cgroup of its own and `memory.peak` cannot be read per command. Largest process is what `/usr/bin/time -v` reports. Every row ran on `namespace-profile-linux-default` (4 vCPU, 8 GB). A command stops after 45 minutes. A row marked killed for memory lost a process to the kernel while it ran. A row with several commands adds their times and takes the largest peak. The remote cache is off in every vp row except the one that names it. The distilled rows build this pull request's distilled checkout with both tools.",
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
