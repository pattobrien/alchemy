import { appendFileSync, readFileSync } from "node:fs";

interface Diagnostic {
  readonly code?: string;
  readonly filename?: string;
  readonly labels?: ReadonlyArray<{ readonly span?: { readonly line?: number } }>;
}

const keys = (files: string) =>
  new Set(
    files
      .split(",")
      .flatMap(
        (file) =>
          (JSON.parse(readFileSync(file, "utf8")) as { diagnostics: Diagnostic[] }).diagnostics,
      )
      .map((d) => `${d.code ?? "?"} ${d.filename ?? "?"}:${d.labels?.[0]?.span?.line ?? "?"}`),
  );

const [label, left, right] = process.argv.slice(2);
if (label === undefined || left === undefined || right === undefined) {
  throw new Error("usage: lint-findings.ts <label> <a.json,b.json> <c.json>");
}
const a = keys(left);
const b = keys(right);
const onlyLeft = [...a].filter((key) => !b.has(key)).sort();
const onlyRight = [...b].filter((key) => !a.has(key)).sort();
const lines = [
  `### ${label}`,
  `left ${a.size} findings, right ${b.size} findings, only left ${onlyLeft.length}, only right ${onlyRight.length}`,
  "```",
  ...onlyLeft.slice(0, 150).map((key) => `- ${key}`),
  ...onlyRight.slice(0, 150).map((key) => `+ ${key}`),
  "```",
];
console.log(lines.join("\n"));
appendFileSync(process.env.GITHUB_STEP_SUMMARY ?? "/dev/null", `${lines.join("\n")}\n`);
