import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const scope = process.argv[2];
const scopes = ["stack", "main-ignore", "main-ignore-src-tsconfigs"];
if (scope === undefined || !scopes.includes(scope)) {
  throw new Error(`usage: measure-scope.ts <${scopes.join("|")}>`);
}

const mainIgnorePatterns = [
  "submodules/**",
  "packages/alchemy/test/**",
  "packages/integration-tests/test/**",
  "packages/domain/test/**",
  "packages/alchemy-test/**",
  "examples/**",
  "demos/**",
  "**/fixtures/**",
  "**/*.test.ts",
];

const changed: string[] = [];

if (scope !== "stack") {
  const config = "oxlint.config.ts";
  const stackLine = `ignorePatterns: ["submodules/**", "examples/**", "demos/**", "**/fixtures/**"],`;
  const text = readFileSync(config, "utf8");
  if (!text.includes(stackLine))
    throw new Error(`${config} no longer has the stack's ignorePatterns`);
  writeFileSync(
    config,
    text.replace(stackLine, `ignorePatterns: ${JSON.stringify(mainIgnorePatterns)},`),
  );
  changed.push(config);
}

if (scope === "main-ignore-src-tsconfigs") {
  const tsconfigs = execFileSync("git", ["ls-files", "*tsconfig*.json"], { encoding: "utf8" })
    .split("\n")
    .filter(
      (file) =>
        file !== "" &&
        !/^(examples|demos|submodules)\//.test(file) &&
        !file.includes("/fixtures/") &&
        !file.includes("/test/"),
    );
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
}

console.log(`scope ${scope}: changed ${changed.length} files`);
writeFileSync(process.env.GITHUB_OUTPUT ?? "/dev/stdout", `files=${changed.join(" ")}\n`, {
  flag: "a",
});
