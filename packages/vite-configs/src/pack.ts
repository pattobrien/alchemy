import path from "node:path";
import type { UserConfig } from "vite-plus";
import type { PackUserConfig } from "vite-plus/pack";

type TaskDefinition = NonNullable<NonNullable<UserConfig["run"]>["tasks"]>[string];
type Task = Exclude<TaskDefinition, string | ReadonlyArray<string>>;
type TaskDependency = NonNullable<Task["dependsOn"]>[number];

export const dependencyBuilds: TaskDependency = {
  task: "build",
  from: ["dependencies", "devDependencies", "peerDependencies"],
};

const dependencyPacks: TaskDependency = {
  task: "pack",
  from: ["dependencies", "devDependencies", "peerDependencies"],
};

export interface LibraryPackOptions {
  readonly generate?: boolean;
  readonly worker?: boolean;
  readonly sourceOnly?: ReadonlyArray<string>;
  readonly outDir?: string;
  readonly thirdPartyLicenses?: boolean;
  readonly readme?: boolean;
}

type ExportValue = string | null | Record<string, string>;
type ExportMap = Record<string, ExportValue>;

const isInternal = (key: string) => key.split("/").includes("internal");

const internalBlocks = (keys: ReadonlyArray<string>) => {
  const directories = new Set<string>();
  let rootFile = false;
  let nestedFile = false;
  for (const key of keys) {
    const segments = key.split("/");
    const index = segments.indexOf("internal");
    if (index === -1) continue;
    if (index < segments.length - 1) directories.add(`${segments.slice(0, index + 1).join("/")}/*`);
    else if (segments.length === 2) rootFile = true;
    else nestedFile = true;
  }
  return {
    ...Object.fromEntries([...directories].sort().map((directory) => [directory, null])),
    ...(rootFile ? { "./internal": null } : {}),
    ...(nestedFile ? { "./*/internal": null } : {}),
  };
};

const matches = (pattern: string, key: string) =>
  pattern.endsWith("/*") ? key.startsWith(pattern.slice(0, -1)) : pattern === key;

const repositoryFiles = (options: LibraryPackOptions) => [
  "LICENSE",
  "NOTICE",
  ...(options.thirdPartyLicenses ? ["THIRD_PARTY_LICENSES.md"] : []),
  ...(options.readme ? ["README.md"] : []),
];

export const libraryPack = (options: LibraryPackOptions = {}): PackUserConfig => {
  const outDir = options.outDir ?? "lib";
  const sourceOnly = options.sourceOnly ?? [];

  const published = (source: string): ExportValue => {
    const output = source.replace(/^\.\/src\//, `./${outDir}/`).replace(/\.tsx?$/, "");
    return {
      types: `${output}.d.ts`,
      bun: source,
      ...(options.worker ? { worker: source } : {}),
      default: `${output}.js`,
    };
  };

  const publishedFrom = (sources: ExportMap): ExportMap =>
    Object.fromEntries(
      Object.entries(sources).map(([subpath, source]) => {
        if (typeof source !== "string" || !source.startsWith("./src/")) return [subpath, source];
        if (sourceOnly.some((pattern) => pattern === subpath)) {
          return [subpath, { types: source, bun: source, default: source }];
        }
        return [subpath, published(source)];
      }),
    );

  return {
    entry: ["src/**/*.ts", "src/**/*.tsx", "!src/**/*.d.ts"],
    outDir,
    unbundle: true,
    fixedExtension: false,
    sourcemap: true,
    report: false,
    dts: false,
    deps: { neverBundle: true },
    inputOptions: { external: [/^virtual:/, /\/package\.json$/, /\?worker$/] },
    outputOptions: { sourcemapExcludeSources: true },
    copy: repositoryFiles(options).map((file) => ({ from: `../../${file}`, to: "." })),
    exports: {
      devExports: true,
      customExports: (generated, { chunks, isPublish, pkg }) => {
        if (options.generate === false) return publishedFrom(pkg.exports as ExportMap);

        const packageRoot = path.dirname(pkg.packageJsonPath);
        const sources = new Map<string, string>();
        for (const chunk of chunks.es ?? []) {
          if (chunk.type !== "chunk" || !chunk.isEntry || !chunk.facadeModuleId) continue;
          const key = `./${chunk.fileName.replace(/\.js$/, "")}`;
          sources.set(
            key === "./index" ? "." : key.replace(/\/index$/, ""),
            `./${path.relative(packageRoot, chunk.facadeModuleId).split(path.sep).join("/")}`,
          );
        }
        const keys = Object.keys(generated).filter((key) => key !== "./package.json");
        const indexes = keys
          .filter((key) => key !== "." && !isInternal(key))
          .filter((key) => sources.get(key)?.endsWith("/index.ts"))
          .filter((key) => !sourceOnly.some((pattern) => matches(pattern, key)))
          .sort((a, b) => a.localeCompare(b));

        const entries: ExportMap = {};
        const root = sources.get(".");
        if (root) entries["."] = root;
        for (const subpath of sourceOnly) entries[subpath] = `./src/${subpath.slice(2)}.ts`;
        for (const key of indexes) entries[key] = sources.get(key)!;
        entries["./*"] = "./src/*.ts";
        entries["./package.json"] = "./package.json";

        if (!isPublish) return publishedFrom(entries);
        return Object.fromEntries(
          Object.entries(publishedFrom(entries)).flatMap((entry) =>
            entry[0] === "./*" ? [...Object.entries(internalBlocks(keys)), entry] : [entry],
          ),
        );
      },
    },
  };
};

export const libraryBuild = (options: Pick<LibraryPackOptions, "outDir"> = {}): TaskDefinition => {
  const outDir = options.outDir ?? "lib";
  return {
    command: ["vp pack", `alchemy-declarations --outDir ${outDir}`],
    dependsOn: [dependencyBuilds, dependencyPacks],
    cache: {
      input: [{ auto: true }, `!${outDir}/**`, "!.alchemy/**"],
      output: [{ auto: true }, `${outDir}/**/*.d.ts`, `${outDir}/**/*.d.ts.map`],
    },
  };
};

export const libraryTypecheck = (projects: ReadonlyArray<string> = []): TaskDefinition => ({
  command: ["tsrs --noEmit", ...projects.map((project) => `tsrs --noEmit -p ${project}`)],
  dependsOn: ["build", dependencyBuilds],
  cache: { input: [{ auto: true }, "!.alchemy/**"], output: [] },
});

const workspace = (pattern: string) => ({ pattern, base: "workspace" as const });

export const alchemyTest = (
  options: { readonly defaultPaths?: ReadonlyArray<string> } = {},
): TaskDefinition => ({
  command: [
    "alchemy-test",
    ...(options.defaultPaths ?? []).flatMap((path) => ["--default-path", path]),
  ].join(" "),
  dependsOn: [dependencyBuilds],
  cache: {
    env: [
      "FAST",
      "NO_DESTROY",
      "ALCHEMY_PROFILE",
      "ALCHEMY_STAGE",
      "ALCHEMY_TEST_*",
      "*_TEST",
      "*_TEST_*",
    ],
    untrackedEnv: ["*"],
    input: [
      "test/**",
      ...[
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        ".pnpmfile.mjs",
        ".node-version",
        "patches/**",
        "packages/*/package.json",
        "packages/*/tsconfig.json",
        "packages/*/bin/**",
        "packages/*/src/**",
        "!packages/*/src/**/.cache/**",
        "submodules/distilled/packages/*/package.json",
        "submodules/distilled/packages/*/src/**",
      ].map(workspace),
    ],
    output: [],
  },
});
