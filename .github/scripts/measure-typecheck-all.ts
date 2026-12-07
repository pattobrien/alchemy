import { spawn } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";

const root = process.cwd();
const concurrency = Number(process.argv[2] ?? 4);
const only = process.argv.slice(3);
const patterns = [
  "packages/*/package.json",
  "examples/**/package.json",
  "benchmark/*/package.json",
  "scripts/package.json",
  "stacks/package.json",
];
const packages = patterns
  .flatMap((pattern) =>
    globSync(pattern, { cwd: root, exclude: (name) => name === "node_modules" }),
  )
  .map((file) => dirname(file))
  .filter((dir) => only.length === 0 || only.includes(dir))
  .flatMap((dir) => {
    const manifest = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
    const script: string | undefined = manifest.scripts?.typecheck;
    return script === undefined ? [] : [{ dir, commands: script.split(" && ") }];
  });

const run = (dir: string, command: string) =>
  new Promise<number>((done) => {
    const bins = [join(root, dir, "node_modules/.bin"), join(root, "node_modules/.bin")].filter(
      (bin) => existsSync(bin),
    );
    const child = spawn(command, {
      cwd: resolve(root, dir),
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PATH: [...bins, process.env.PATH].join(delimiter) },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => {
      process.stdout.write(`--- ${dir}$ ${command} exit=${code}\n${output}`);
      done(code ?? 1);
    });
  });

const failed: string[] = [];
const queue = [...packages];
const worker = async () => {
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const command of next.commands) {
      if ((await run(next.dir, command)) !== 0) failed.push(`${next.dir}$ ${command}`);
    }
  }
};
await Promise.all(Array.from({ length: concurrency }, worker));
const projects = packages.reduce((sum, item) => sum + item.commands.length, 0);
console.log(`=== ${packages.length} packages, ${projects} projects, ${failed.length} failed`);
for (const entry of failed) console.log(`FAILED ${entry}`);
process.exit(failed.length === 0 ? 0 : 1);
