import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UNSTAMPED_SPEC } from "../plugins/preview-install.ts";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));

const given = process.env.PREVIEW_PACKAGE_TAG;
if (!given || !/^[\w:.-]+$/.test(given)) {
  throw new Error(
    `PREVIEW_PACKAGE_TAG must be a preview registry tag, got ${JSON.stringify(given)}`,
  );
}
const tag = given.replace(/^([0-9a-f]{7})[0-9a-f]{33}$/, "$1");

const rendered = (await fs.readdir(dist, { recursive: true })).filter((file) =>
  /\.(html|xml)$/.test(file),
);

const stamp = async (file: string) => {
  const target = path.join(dist, file);
  const content = await fs.readFile(target, "utf8");
  let specs = 0;
  const stamped = content.replace(UNSTAMPED_SPEC, (_spec, untagged: string) => {
    specs++;
    return `${untagged}${tag}`;
  });
  if (specs > 0) await fs.writeFile(target, stamped);
  return specs;
};

let specs = 0;
let stampedFiles = 0;
const BATCH = 32;
for (let i = 0; i < rendered.length; i += BATCH) {
  for (const count of await Promise.all(rendered.slice(i, i + BATCH).map(stamp))) {
    specs += count;
    if (count > 0) stampedFiles++;
  }
}

if (specs === 0) {
  throw new Error(
    "No preview install commands found in dist. Build with PREVIEW_PACKAGES=1 before stamping.",
  );
}
console.log(`Stamped ${specs} install commands in ${stampedFiles} files with ${tag}`);
