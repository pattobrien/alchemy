import path from "node:path";
import { defineConfig, loadEnv } from "vite-plus";
import type { PackUserConfig as UserConfig } from "vite-plus/pack";
import { configDefaults } from "vite-plus/test/config";
import { DEFAULT_COMPATIBILITY_DATE } from "./src/core/internal/constants.ts";
import {
  InternalWorkerExportPlugin,
  RuntimeSubpathExportPlugin,
} from "./src/internal/build-tools/index.ts";
import cloudflare from "./src/rolldown/plugin.ts";

/**
 * Internal workers are built per compatibility-flag set: the `cloudflare`
 * plugin adjusts its bundling (Node.js polyfills, warnings) based on the
 * flags, which apply to a whole build.
 */
const workerConfig = (
  entry: Array<string> | Record<string, string>,
  options: { compatibilityFlags?: Array<string>; clean?: boolean } = {},
): UserConfig => ({
  entry,
  outDir: "dist/core/workers",
  clean: options.clean,
  tsconfig: "tsconfig.json",
  format: "esm",
  minify: {
    mangle: false,
  },
  target: "esnext",
  dts: false,
  // The cloudflare/build-utils plugins are typed against the workspace's
  // rolldown while tsdown's `UserConfig` is typed against its own nested
  // copy; the structural compare between the two plugin types blows tsc's
  // depth limit, so bridge through `unknown`.
  plugins: [
    cloudflare({
      compatibilityDate: DEFAULT_COMPATIBILITY_DATE,
      compatibilityFlags: options.compatibilityFlags,
      externalRequire: false,
    }),
    InternalWorkerExportPlugin(),
  ] as unknown as UserConfig["plugins"],
  deps: {
    neverBundle: [/^cloudflare-internal:/],
    alwaysBundle: [/.+/],
  },
  outputOptions: {
    entryFileNames: "[name].mjs",
  },
});

// Declarations are emitted by tsrs, the same checker `pnpm typecheck` runs.
const DTS = { incremental: false, generator: "tsrs" } as const;

const packs: Array<UserConfig> = [
  {
    entry: ["src/rolldown/**/*.ts", "!src/rolldown/test/**/*.ts"],
    outDir: "dist/rolldown",
    tsconfig: "tsconfig.json",
    unbundle: true,
    dts: DTS,
    shims: false,
    sourcemap: true,
    target: "esnext",
    format: "esm",
    outputOptions: {
      entryFileNames: "[name].js",
    },
  },
  // `internal/shared.worker.ts` is a module shared between the workers, not a
  // worker itself, so it isn't an entry: it's bundled into its importers (as
  // a shared chunk when there are several).
  workerConfig([
    "src/core/**/*.worker.ts",
    "!src/core/internal/shared.worker.ts",
    "!src/core/**/R2Bucket.worker.ts",
  ]),
  // The R2 worker uses `node:crypto`; the 2026-11-17 date enables Node.js
  // compatibility without a redundant flag. Don't
  // clean the shared `dist/workers` directory, which the previous config
  // already populated. The entry is named explicitly to keep the output at
  // the path `worker:` imports resolve to.
  workerConfig(
    {
      "bindings/r2-bucket/R2Bucket.worker": "src/core/bindings/r2-bucket/R2Bucket.worker.ts",
    },
    { clean: false },
  ),
  {
    entry: [
      "src/core/**/*.ts",
      "!src/core/**/*.worker.ts",
      "!src/core/globals.d.ts",
      "!src/core/scripts/**/*.ts",
      "!src/core/test/**/*.ts",
    ],
    outDir: "dist/core/node",
    tsconfig: "tsconfig.json",
    unbundle: true,
    dts: DTS,
    shims: false,
    target: "esnext",
    format: "esm",
    inputOptions: {
      external: [/^#cloudflare-runtime-/],
      makeAbsoluteExternalsRelative: true,
    },
    outputOptions: {
      entryFileNames: (chunkInfo) => {
        const name = chunkInfo.name.replace(
          /(^node_modules\/.+\/node_modules\/)|(^packages\/vendor\/)/,
          "vendor/",
        );
        return `${name}.${name.endsWith(".d") ? "mts" : "mjs"}`;
      },
    },
  },
  {
    entry: ["src/vite/**/*.worker.ts"],
    outDir: "dist/vite/workers",
    tsconfig: "tsconfig.json",
    format: "esm",
    minify: {
      mangle: false,
    },
    plugins: [
      cloudflare({
        compatibilityDate: DEFAULT_COMPATIBILITY_DATE,
        // These workers are exported as single modules, so they cannot carry
        // the helper chunk emitted by the external-require rewrite.
        externalRequire: false,
      }),
      InternalWorkerExportPlugin(),
    ],
    deps: {
      alwaysBundle: [/.+/],
    },
    dts: false,
    outputOptions: {
      entryFileNames: "[name].mjs",
    },
  },
  {
    entry: ["src/vite/plugin.ts"],
    outDir: "dist/vite/node",
    tsconfig: "tsconfig.json",
    dts: DTS,
    shims: false,
    target: "esnext",
    format: "esm",
    plugins: [RuntimeSubpathExportPlugin()],
    deps: {
      // These are subpaths of this consolidated package. Keep them as public
      // imports so the Vite declaration bundle shares the core runtime types.
      neverBundle: [/^@alchemy\.run\/cloudflare-runtime(?:\/|$)/],
    },
    inputOptions: {
      external: [/^#cloudflare-runtime-/, /^@alchemy\.run\/cloudflare-runtime(?:\/|$)/],
      makeAbsoluteExternalsRelative: true,
    },
    outputOptions: {
      exports: "named",
    },
  },
];

const PRIVATE = [
  /^core\/internal\/(?!(constants|internal-worker|Port)$)/,
  /^core\/workerd\/internal\//,
  /^core\/(DockerLoopback|HttpServer)$/,
  /^core\/bindings\/browser\/BrowserEnvironment$/,
  /^core\/bindings\/secrets-store\/SecretsStorePersistence$/,
  /^core\/globals\/(CfImage|ProxyHeaders\.shared)$/,
  /^rolldown\/factory$/,
  /^rolldown\/plugins\/(?!index$)/,
];

const ROOTS: Record<string, string> = {
  "rolldown/plugin": "rolldown",
  "vite/plugin": "vite",
};

const GROUPS = ["core", "rolldown", "vite"];

const exports: NonNullable<Exclude<UserConfig["exports"], boolean>> = {
  customExports: (_generated, { chunks, pkg }) => {
    const packageRoot = path.dirname(pkg.packageJsonPath);
    const relative = (file: string) =>
      `./${path.relative(packageRoot, file).split(path.sep).join("/")}`;
    const entries: Array<[string, Record<string, string>]> = [];
    for (const chunk of chunks.es ?? []) {
      if (chunk.type !== "chunk" || !chunk.isEntry || !chunk.facadeModuleId) continue;
      if (/\.d\.m?ts$/.test(chunk.fileName) || chunk.facadeModuleId.endsWith(".worker.ts"))
        continue;
      const source = relative(chunk.facadeModuleId);
      const module = source.replace(/^\.\/src\//, "").replace(/\.ts$/, "");
      if (PRIVATE.some((pattern) => pattern.test(module))) continue;
      const output = relative(path.resolve(packageRoot, chunk.outDir, chunk.fileName));
      const key = ROOTS[module] ?? module.replace(/\.shared$/, "").replace(/(^|\/)index$/, "");
      entries.push([
        `./${key.replace(/\/$/, "")}`,
        {
          types: output.replace(/\.mjs$/, ".d.mts").replace(/\.js$/, ".d.ts"),
          bun: source,
          worker: source,
          import: output,
        },
      ]);
    }
    const group = (key: string) => GROUPS.indexOf(key.split("/")[1]!);
    entries.sort(([a], [b]) => group(a) - group(b) || a.localeCompare(b));
    return { ...Object.fromEntries(entries), "./package.json": "./package.json" };
  },
};

import { cloudflareTest } from "@cloudflare/vitest-plugin";

const sourceRoot = (...parts: Array<string>) => path.resolve(import.meta.dirname, "src", ...parts);

const coreRoot = sourceRoot("core");
const rolldownRoot = sourceRoot("rolldown");
const viteRoot = sourceRoot("vite");
const workersSharedRoot = sourceRoot("internal/workers-shared");
const workflowsSharedRoot = sourceRoot("internal/workflows-shared");

/**
 * Suites that run Linux container images on a Docker daemon. CI's macOS and
 * Windows runners can't host one (Apple Silicon VMs have no nested
 * virtualization; Windows runs only Windows containers), so
 * cloudflare-tools.yml sets `ALCHEMY_TEST_EXCLUDE_LINUX_CONTAINERS` there and
 * these run on its Linux runner. Everywhere else they run, and a missing
 * daemon fails them.
 */
const linuxContainerSuites = [
  "test/DockerDaemon.test.ts",
  "test/bindings/Container.test.ts",
  "test/bindings/NativeContainer.test.ts",
];

export default defineConfig({
  pack: packs.map((pack, index) => ({
    ...pack,
    exports,
    ...(index === 0
      ? {
          copy: ["LICENSE", "NOTICE", "THIRD_PARTY_LICENSES.md"].map((file) => ({
            from: `../../${file}`,
            to: ".",
          })),
        }
      : {}),
  })),
  test: {
    maxWorkers: process.platform === "win32" ? 2 : undefined,
    projects: [
      {
        root: coreRoot,
        test: {
          name: "core",
          include: ["test/**/*.test.ts"],
          exclude: process.env.ALCHEMY_TEST_EXCLUDE_LINUX_CONTAINERS
            ? [...configDefaults.exclude, ...linuxContainerSuites]
            : configDefaults.exclude,
          setupFiles: ["./test/setup.ts"],
          pool: "forks",
          testTimeout: 30_000,
          hookTimeout: 30_000,
          retry: process.env.CI ? 2 : 0,
        },
      },
      {
        root: rolldownRoot,
        test: {
          name: "rolldown",
          env: loadEnv("test", rolldownRoot, "TEST"),
          include: ["test/**/*.test.ts"],
          setupFiles: ["./test/setup.ts"],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          pool: "forks",
          fileParallelism: true,
        },
      },
      {
        root: viteRoot,
        resolve: {
          alias: {
            "#": viteRoot,
          },
        },
        test: {
          name: "vite",
          env: loadEnv("test", viteRoot, "TEST"),
          include: ["test/**/*.test.ts"],
          setupFiles: ["./test/setup.ts"],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          pool: "forks",
          fileParallelism: true,
        },
      },
      {
        root: workersSharedRoot,
        test: {
          name: "workers-shared-node",
          include: ["node/**/*.test.ts", "shared/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        root: workersSharedRoot,
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: sourceRoot("internal/workers-shared/workers/asset-worker/wrangler.jsonc"),
            },
          }),
        ],
        test: {
          name: "workers-shared-assets",
          include: ["workers/asset-worker/tests/**/*.test.ts"],
          globals: true,
          testTimeout: 50_000,
        },
      },
      {
        root: workersSharedRoot,
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: sourceRoot(
                "internal/workers-shared/workers/router-worker/wrangler.jsonc",
              ),
            },
          }),
        ],
        test: {
          name: "workers-shared-router",
          include: ["workers/router-worker/tests/**/*.test.ts"],
          testTimeout: 50_000,
        },
      },
      {
        root: workflowsSharedRoot,
        plugins: [
          cloudflareTest({
            miniflare: {
              compatibilityFlags: ["service_binding_extra_handlers"],
            },
            wrangler: {
              configPath: sourceRoot("internal/workflows-shared/wrangler.jsonc"),
            },
          }),
        ],
        test: {
          name: "workflows-shared",
          include: ["test/**/*.test.ts"],
          globalSetup: ["./test/global-setup.ts"],
          testTimeout: 50_000,
        },
      },
    ],
  },
  run: {
    tasks: {
      build: {
        command: "vp pack",
        dependsOn: [
          { task: "build", from: ["dependencies", "devDependencies", "peerDependencies"] },
        ],
        cache: { input: [{ auto: true }, "!dist/**"] },
      },
      test: {
        command: "vitest run",
        cache: false,
        dependsOn: ["build"],
      },
    },
  },
});
