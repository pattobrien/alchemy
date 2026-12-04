import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { command as platformCommand } from "./package-build.ts";

export const distilledPackages = "submodules/distilled/packages";

const EMIT_CONCURRENCY = 8;

/**
 * Names (directory names under distilled's `packages/`) of the distilled SDKs
 * non-distilled workspace projects depend on, plus their distilled dependencies.
 */
export const usedDistilled = Effect.fn(function* (root: string) {
  const spawner = yield* ChildProcessSpawner;
  const output = yield* spawner.string(
    yield* platformCommand("pnpm", ["ls", "-r", "--depth", "0", "--json", "--loglevel", "error"], {
      cwd: root,
    }),
  );
  type Project = {
    path: string;
    dependencies?: Record<string, { path?: string }>;
    devDependencies?: Record<string, { path?: string }>;
    optionalDependencies?: Record<string, { path?: string }>;
  };
  const projects = JSON.parse(output) as Array<Project>;
  const marker = `/${distilledPackages}/`;
  const isDistilled = (path: string) => path.replaceAll("\\", "/").includes(marker);
  const nameOf = (path: string) => path.replaceAll("\\", "/").split(marker)[1]!.split("/")[0]!;
  const distilledDeps = (project: Project) =>
    [project.dependencies, project.devDependencies, project.optionalDependencies]
      .flatMap((deps) => Object.values(deps ?? {}))
      .flatMap((dep) => (dep.path && isDistilled(dep.path) ? [nameOf(dep.path)] : []));
  const byName = new Map(
    projects.filter((p) => isDistilled(p.path)).map((p) => [nameOf(p.path), p] as const),
  );
  const used = new Map<string, ReadonlyArray<string>>();
  const queue = projects.filter((p) => !isDistilled(p.path)).flatMap(distilledDeps);
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (used.has(name)) continue;
    const project = byName.get(name);
    const dependencies = project ? distilledDeps(project) : [];
    used.set(name, dependencies);
    queue.push(...dependencies);
  }
  return used;
});

export const emittedDistilled = Effect.fn(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const used = yield* usedDistilled(root);
  const emitted = yield* Effect.filter(
    [...used.keys()].sort(),
    Effect.fnUntraced(function* (name) {
      const directory = path.join(root, distilledPackages, name);
      if (!(yield* fs.exists(path.join(directory, "tsconfig.json")))) return false;
      const manifest = yield* fs
        .readFileString(path.join(directory, "package.json"))
        .pipe(Effect.orElseSucceed(() => ""));
      return manifest.includes('"./lib/');
    }),
    { concurrency: 16 },
  );
  return new Map(emitted.map((name) => [name, used.get(name)!] as const));
});

const emitOrder = (
  names: ReadonlyArray<string>,
  dependencies: ReadonlyMap<string, ReadonlyArray<string>>,
) => {
  const selected = new Set(names);
  const depth = new Map<string, number>();
  const depthOf = (name: string, path: ReadonlyArray<string>): number => {
    const known = depth.get(name);
    if (known !== undefined) return known;
    if (path.includes(name)) {
      throw new Error(`Distilled packages depend on each other: ${[...path, name].join(" → ")}`);
    }
    const value = Math.max(
      0,
      ...(dependencies.get(name) ?? [])
        .filter((dependency) => selected.has(dependency))
        .map((dependency) => depthOf(dependency, [...path, name]) + 1),
    );
    depth.set(name, value);
    return value;
  };
  const groups: Array<Array<string>> = [];
  for (const name of names) (groups[depthOf(name, [])] ??= []).push(name);
  return groups;
};

export const emitDistilled = Effect.fn(function* (
  root: string,
  packages: ReadonlyMap<string, ReadonlyArray<string>>,
) {
  if (packages.size === 0) return;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner;
  const names = [...packages.keys()];
  const pathEnv = yield* Config.String("PATH").pipe(Config.withDefault(""));
  const binPath = [path.join(root, "node_modules", ".bin"), pathEnv].join(
    process.platform === "win32" ? ";" : ":",
  );
  yield* Effect.logInfo(`Emitting distilled packages: ${names.join(", ")}`);
  for (const group of emitOrder(names, packages)) {
    yield* Effect.forEach(
      group,
      Effect.fnUntraced(function* (name) {
        const exitCode = yield* spawner.exitCode(
          yield* platformCommand("tsrs", ["-b"], {
            cwd: path.join(root, distilledPackages, name),
            env: { PATH: binPath },
            extendEnv: true,
            stdin: "inherit",
            stdout: "inherit",
            stderr: "inherit",
          }),
        );
        if (exitCode !== 0) {
          return yield* Effect.fail(
            new Error(`Distilled emit of ${name} failed with exit code ${exitCode}`),
          );
        }
      }),
      { concurrency: EMIT_CONCURRENCY, discard: true },
    );
  }
});

export const bundledDistilled = Effect.fn(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const emitted = yield* emittedDistilled(root);
  return yield* Effect.filter(
    [...emitted.keys()].filter((name) => name !== "core"),
    (name) => fs.exists(path.join(root, distilledPackages, name, "src", "services")),
    { concurrency: 16 },
  );
});

export const bundleDistilled = Effect.fn(function* (root: string) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner;
  const names = yield* bundledDistilled(root);
  if (names.length === 0) return;
  yield* Effect.logInfo(`Bundling distilled packages: ${names.join(", ")}`);
  const pathEnv = yield* Config.String("PATH").pipe(Config.withDefault(""));
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make(
      "node",
      ["scripts/bundle-lib.ts", ...names.map((name) => `packages/${name}`)],
      {
        cwd: path.join(root, distilledPackages, ".."),
        env: {
          PATH: [path.join(root, "node_modules", ".bin"), pathEnv].join(
            process.platform === "win32" ? ";" : ":",
          ),
        },
        extendEnv: true,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      },
    ),
  );
  if (exitCode !== 0) {
    return yield* Effect.fail(new Error(`Distilled bundle failed with exit code ${exitCode}`));
  }
});
