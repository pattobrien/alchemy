import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const mode = process.argv[2];
const modes = ["build", "restore", "lint"];
if (mode === undefined || !modes.includes(mode)) {
  throw new Error(`usage: measure-combined.ts <${modes.join("|")}>`);
}

const root = process.cwd();
const distilled = path.join(root, "submodules/distilled");
const tsrs = path.join(root, "node_modules/.bin/tsrs");
const changed: string[] = [];

const replaceOnce = (file: string, from: string, to: string) => {
  const text = readFileSync(file, "utf8");
  if (!text.includes(from)) throw new Error(`${file} does not contain ${from}`);
  writeFileSync(file, text.replace(from, to));
  changed.push(path.relative(root, file));
};

const dropDtsPlugin = (file: string) => {
  const text = readFileSync(file, "utf8");
  const next = text
    .split("\n")
    .filter((line) => !line.includes("rolldown-plugin-dts") && !line.includes("plugins: [dts("))
    .join("\n");
  if (next === text || next.includes("dts("))
    throw new Error(`${file}: the dts plugin was not removed`);
  writeFileSync(file, next);
  changed.push(path.relative(root, file));
};

const packageDirs = (base: string) =>
  readdirSync(base)
    .map((name) => path.join(base, name))
    .filter((dir) => existsSync(path.join(dir, "package.json")));

const usesConfig = (dir: string, marker: string) => {
  const config = path.join(dir, "vite.config.ts");
  return existsSync(config) && readFileSync(config, "utf8").includes(marker);
};

const stripJsonComments = (text: string) =>
  text.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1");

const writeDtsConfigs = (dirs: ReadonlyArray<string>) => {
  const byName = new Map<string, string>();
  for (const dir of dirs) {
    byName.set(JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).name, dir);
  }
  const kinds = ["dependencies", "peerDependencies", "optionalDependencies", "devDependencies"];
  for (const [name, dir] of byName) {
    const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    const siblings = new Set<string>();
    for (const kind of kinds) {
      for (const dep of Object.keys(pkg[kind] ?? {})) {
        if (dep !== name && byName.has(dep)) siblings.add(dep);
      }
    }
    const tsconfig = JSON.parse(
      stripJsonComments(readFileSync(path.join(dir, "tsconfig.json"), "utf8")),
    );
    const config = {
      extends: "./tsconfig.json",
      include: ["src/**/*.ts", "src/**/*.tsx", "src/**/*.json"],
      exclude: ["src/**/*.test.ts", "src/**/*.test.tsx"],
      compilerOptions: {
        composite: true,
        noEmit: false,
        emitDeclarationOnly: true,
        declaration: true,
        declarationMap: true,
        noCheck: true,
        rootDir: "./src",
        outDir: "./lib",
        tsBuildInfoFile: "./tsconfig.dts.tsbuildinfo",
      },
      references: [
        ...(tsconfig.references ?? []).map((reference: { path: string }) => ({
          path: reference.path,
        })),
        ...[...siblings].map((sibling) => ({
          path: `${path.relative(dir, byName.get(sibling)!)}/tsconfig.dts.json`,
        })),
      ],
    };
    writeFileSync(path.join(dir, "tsconfig.dts.json"), `${JSON.stringify(config, null, 2)}\n`);
  }
  console.log(`wrote tsconfig.dts.json for ${byName.size} packages`);
};

if (mode === "build") {
  dropDtsPlugin(path.join(distilled, "scripts/pack-config.ts"));
  const sdks = packageDirs(path.join(distilled, "packages")).filter((dir) =>
    usesConfig(dir, "pack-config"),
  );
  for (const dir of sdks) {
    replaceOnce(
      path.join(dir, "package.json"),
      `"build": "vp pack"`,
      `"build": "vp pack && ${tsrs} -b --emitDeclarationOnly"`,
    );
  }
  console.log(`distilled: ${sdks.length} build scripts rewritten`);

  dropDtsPlugin(path.join(root, "scripts/pack-config.ts"));
  const libraries = packageDirs(path.join(root, "packages")).filter((dir) =>
    usesConfig(dir, "libraryPack"),
  );
  writeDtsConfigs(libraries);
  for (const dir of libraries) {
    replaceOnce(
      path.join(dir, "package.json"),
      `"build": "vp pack"`,
      `"build": "vp pack && ${tsrs} -b tsconfig.dts.json --emitDeclarationOnly"`,
    );
  }
  console.log(`alchemy: ${libraries.length} build scripts rewritten`);
}

if (mode === "restore") {
  const git = (cwd: string, args: ReadonlyArray<string>) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  const restore = (cwd: string) => {
    const files = git(cwd, ["diff", "--name-only", "--", "scripts/pack-config.ts", "packages"])
      .split("\n")
      .filter((file) => file === "scripts/pack-config.ts" || file.endsWith("/package.json"));
    if (files.length > 0) git(cwd, ["checkout", "--", ...files]);
    console.log(`${cwd}: restored ${files.length} files`);
  };
  restore(distilled);
  restore(root);
  for (const dir of packageDirs(path.join(root, "packages"))) {
    rmSync(path.join(dir, "tsconfig.dts.json"), { force: true });
    rmSync(path.join(dir, "tsconfig.dts.tsbuildinfo"), { force: true });
  }
}

if (mode === "lint") {
  replaceOnce(
    path.join(root, "oxlint.config.ts"),
    "export default config;",
    `type Rules = NonNullable<OxlintConfig["rules"]>;
const alchemyRules = (rules: Rules | undefined, keep: boolean): Rules =>
  Object.fromEntries(
    Object.entries(rules ?? {}).filter(([rule]) => rule.startsWith("alchemy/") === keep),
  );
const overrides = config.overrides ?? [];

export default process.env.MEASURE_LINT_PASS === "js"
  ? ({
      jsPlugins: config.jsPlugins,
      plugins: [],
      categories: { correctness: "off" },
      ignorePatterns: config.ignorePatterns,
      rules: alchemyRules(config.rules, true),
      overrides: overrides
        .map((override) => ({ ...override, rules: alchemyRules(override.rules, true) }))
        .filter((override) => Object.keys(override.rules).length > 0),
    } satisfies OxlintConfig)
  : ({
      ...config,
      jsPlugins: [],
      rules: alchemyRules(config.rules, false),
      overrides: overrides.map((override) => ({
        ...override,
        rules: alchemyRules(override.rules, false),
      })),
    } satisfies OxlintConfig);`,
  );

  let swapped = 0;
  for (const dir of packageDirs(path.join(root, "packages"))) {
    const file = path.join(dir, "package.json");
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    const published = pkg.publishConfig?.exports;
    if (!published || !JSON.stringify(published).includes("./lib/")) continue;
    if (!existsSync(path.join(dir, "lib"))) continue;
    pkg.exports = published;
    writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
    changed.push(path.relative(root, file));
    swapped++;
  }
  console.log(`exports swapped to built declarations in ${swapped} packages`);
}

writeFileSync(process.env.GITHUB_OUTPUT ?? "/dev/stdout", `files=${changed.join(" ")}\n`, {
  flag: "a",
});
