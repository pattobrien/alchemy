import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const base = process.argv[2];
if (base === undefined) throw new Error("usage: measure-exports.ts <packages directory>");

const swapped: string[] = [];
for (const name of readdirSync(base)) {
  const file = join(base, name, "package.json");
  if (!existsSync(file) || !existsSync(join(base, name, "lib"))) continue;
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  const published = pkg.publishConfig?.exports;
  if (published === undefined || !JSON.stringify(published).includes("./lib/")) continue;
  pkg.exports = published;
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
  swapped.push(name);
}
console.log(`${base}: exports swapped to the published map in ${swapped.length} packages`);
