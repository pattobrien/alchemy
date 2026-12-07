import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const tsconfigs = execFileSync("git", ["ls-files", "*tsconfig*.json"], { encoding: "utf8" })
  .split("\n")
  .filter(
    (file) =>
      file !== "" &&
      !/^(examples|demos|submodules)\//.test(file) &&
      !file.includes("/fixtures/") &&
      !file.includes("/test/"),
  );
const changed: string[] = [];
for (const file of tsconfigs) {
  const text = readFileSync(file, "utf8");
  let inInclude = false;
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    if (/"include"\s*:\s*\[.*\]/.test(line)) {
      lines.push(line.replace(/"test(?:\/[^"]*)?",\s*|,\s*"test(?:\/[^"]*)?"(?=\s*\])/g, ""));
      continue;
    }
    if (/"include"\s*:\s*\[/.test(line)) inInclude = true;
    else if (inInclude && /^\s*\]/.test(line)) inInclude = false;
    if (inInclude && /^\s*"test(?:\/[^"]*)?",?\s*$/.test(line)) continue;
    lines.push(line);
  }
  const next = lines.join("\n");
  if (next !== text) {
    writeFileSync(file, next);
    changed.push(file);
  }
}
console.log(`dropped test from ${changed.length} tsconfig includes`);
