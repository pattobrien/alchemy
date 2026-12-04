import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const REGISTRY = "https://npm.pkg.github.com";
const REPOSITORY = "https://github.com/pattobrien/alchemy.git";
const DISTILLED_SCOPE = "@distilled.cloud/";
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

interface Manifest {
  name: string;
  version: string;
  private?: boolean;
  alchemy?: { contributes?: Array<unknown> };
  repository?: unknown;
  publishConfig?: Record<string, unknown>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

const readManifest = (path: string): Manifest => JSON.parse(readFileSync(path, "utf8"));

const { distilled }: { distilled: string } = JSON.parse(
  readFileSync(join(import.meta.dirname, "fork.json"), "utf8"),
);

const publishable = new Set(
  readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => readManifest(join(root, "packages", entry.name, "package.json")))
    .filter((manifest) => manifest.private !== true)
    .map((manifest) => manifest.name),
);

const forkName = (name: string) =>
  name === "alchemy"
    ? "@pattobrien/alchemy"
    : `@pattobrien/alchemy-${name.replace(/^@alchemy\.run\//, "")}`;

const beforePacking = (pkg: Manifest, dir: string): Manifest => {
  const source = pkg.name;
  if (!publishable.has(source)) return pkg;
  const target = (name: string) =>
    publishable.has(name)
      ? `npm:${forkName(name)}@${pkg.version}`
      : name.startsWith(DISTILLED_SCOPE)
        ? `npm:@pattobrien/distilled-${name.slice(DISTILLED_SCOPE.length)}@${distilled}`
        : undefined;
  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = pkg[field];
    if (dependencies === undefined) continue;
    for (const name of Object.keys(dependencies)) {
      const to = target(name);
      if (to !== undefined) dependencies[name] = to;
    }
  }
  pkg.name = forkName(source);
  if (Array.isArray(pkg.alchemy?.contributes)) {
    pkg.alchemy.contributes = pkg.alchemy.contributes.map((specifier) =>
      typeof specifier === "string" && (specifier === source || specifier.startsWith(`${source}/`))
        ? `${pkg.name}${specifier.slice(source.length)}`
        : specifier,
    );
  }
  pkg.repository = { type: "git", url: REPOSITORY, directory: relative(root, dir) };
  pkg.publishConfig = { ...pkg.publishConfig, registry: REGISTRY };
  return pkg;
};

export const hooks = { beforePacking };
