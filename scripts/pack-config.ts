import path from "node:path";
import { dts } from "rolldown-plugin-dts";
import type { PackUserConfig } from "vite-plus/pack";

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

  const publishedFrom = (workspace: ExportMap): ExportMap =>
    Object.fromEntries(
      Object.entries(workspace).map(([subpath, source]) => {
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
    plugins: [dts({ generator: "tsrs" })],
    deps: { neverBundle: true },
    inputOptions: { external: [/^virtual:/, /\/package\.json$/, /\?worker$/] },
    copy: repositoryFiles(options).map((file) => ({ from: `../../${file}`, to: "." })),
    exports: {
      devExports: true,
      customExports: (generated, { isPublish, chunks, pkg }) => {
        if (options.generate === false) {
          const workspace = pkg.exports as ExportMap;
          return isPublish ? publishedFrom(workspace) : workspace;
        }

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

        const workspace: ExportMap = {};
        const root = sources.get(".");
        if (root) workspace["."] = root;
        for (const subpath of sourceOnly) workspace[subpath] = `./src/${subpath.slice(2)}.ts`;
        for (const key of indexes) workspace[key] = sources.get(key)!;
        workspace["./*"] = "./src/*.ts";
        workspace["./package.json"] = "./package.json";
        if (!isPublish) return workspace;

        const result = publishedFrom(workspace);
        return Object.fromEntries(
          Object.entries(result).flatMap((entry) =>
            entry[0] === "./*" ? [...Object.entries(internalBlocks(keys)), entry] : [entry],
          ),
        );
      },
    },
  };
};
