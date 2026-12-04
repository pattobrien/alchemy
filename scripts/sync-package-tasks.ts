import { matchesGlob } from "node:path";
import { pathToFileURL } from "node:url";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import { API } from "tsrs/async";
import { bundledDistilled, distilledPackages, emittedDistilled } from "./distilled.ts";
import { command as platformCommand } from "./package-build.ts";
import { providerPackages } from "./provider-packages.ts";

const CHECK = "check:types";
const LINT = "check:lint";
const LINT_ROOT = "lint:root";
const LINT_PROVIDERS = "lint:providers";
const LINT_PROVIDERS_SCRIPT = "scripts/lint-providers.ts";
const LINT_CONFIG = "oxlint.config.ts";
const EMIT = "//#distilled:emit";
const BUILD = "build:package";

const LINTED_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".vue",
  ".astro",
  ".svelte",
]);

const generatedIn = {
  package: (name: string) =>
    name === CHECK || name.startsWith(`${CHECK}:`) || name === LINT || name === LINT_PROVIDERS,
  root: (name: string) => name === LINT_ROOT,
};

const separateTasks: Record<string, Record<string, string>> = {
  "packages/alchemy": { "tsconfig.test.json": `${CHECK}:test` },
};

const unreferencedChecks: Record<string, ReadonlyArray<string>> = {
  "packages/frontend-frameworks": ["tsrs --noEmit -p tsconfig.test.json"],
};

class TypeScriptApiError extends Data.TaggedError("TypeScriptApiError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

class LintConfigError extends Data.TaggedError("LintConfigError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

class OutOfSync extends Data.TaggedError("OutOfSync")<{
  readonly message: string;
}> {}

const Manifest = Schema.Struct({
  name: Schema.String,
  scripts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  optionalDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest));
const decodeRaw = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const Turbo = Schema.Struct({
  tasks: Schema.Record(
    Schema.String,
    Schema.Struct({
      dependsOn: Schema.String.pipe(Schema.Array, Schema.optionalKey),
      inputs: Schema.String.pipe(Schema.Array, Schema.optionalKey),
      outputs: Schema.String.pipe(Schema.Array, Schema.optionalKey),
    }),
  ),
});
const decodeTurbo = Schema.decodeUnknownEffect(Schema.fromJsonString(Turbo));

const Projects = Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String }));
const decodeProjects = Schema.decodeUnknownEffect(Schema.fromJsonString(Projects));

const LintConfig = Schema.Struct({
  default: Schema.Struct({ ignorePatterns: Schema.Array(Schema.String) }),
});
const decodeLintConfig = Schema.decodeUnknownEffect(LintConfig);

const Extends = Schema.Struct({
  extends: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
});
const decodeExtends = Schema.decodeUnknownEffect(Extends);

interface Project {
  readonly name: string;
  readonly directory: string;
  readonly dependencies: ReadonlyArray<string>;
  readonly scripts: Readonly<Record<string, string>>;
  readonly generated: (script: string) => boolean;
}

interface Task {
  readonly project: Project;
  readonly name: string;
  readonly entries: Array<string>;
  readonly configs: Set<string>;
}

const command = Command.make(
  "sync-package-tasks",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Fail if any package's generated task scripts are out of date"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({ check }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner;
    const root = path.resolve(import.meta.dirname, "..");
    const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");
    const fail = (message: string) => Effect.fail(new OutOfSync({ message }));

    const listed = yield* decodeProjects(
      yield* spawner.string(
        yield* platformCommand(
          "pnpm",
          ["ls", "-r", "--depth", "-1", "--json", "--loglevel", "error"],
          { cwd: root },
        ),
      ),
    );
    const distilledRoot = path.join(root, distilledPackages);
    const isDistilled = (file: string) => file.startsWith(distilledRoot + path.sep);
    const readProject = Effect.fn(function* (directory: string) {
      const manifest = yield* decodeManifest(
        yield* fs.readFileString(path.join(directory, "package.json")),
      );
      return {
        name: manifest.name,
        directory,
        dependencies: [
          manifest.dependencies,
          manifest.devDependencies,
          manifest.optionalDependencies,
        ].flatMap((dependencies) => Object.keys(dependencies ?? {})),
        scripts: manifest.scripts ?? {},
        generated: directory === root ? generatedIn.root : generatedIn.package,
      } satisfies Project;
    });
    const rootProject = yield* readProject(root);
    const projects = new Map<string, Project>();
    const foreign: Array<Project> = [];
    for (const { path: directory } of listed) {
      if (directory === root) continue;
      const project = yield* readProject(directory);
      if (isDistilled(directory)) foreign.push(project);
      else projects.set(directory, project);
    }
    const ownerOf = (file: string) => {
      for (let directory = path.dirname(file); ; directory = path.dirname(directory)) {
        const project = projects.get(directory);
        if (project) return project;
        if (directory === root || directory === path.dirname(directory)) return undefined;
      }
    };

    const api = yield* Effect.acquireRelease(
      Effect.try({
        try: () => new API(),
        catch: (cause) => new TypeScriptApiError({ message: "Failed to start tsrs API", cause }),
      }),
      (api) => Effect.promise(() => api.close()),
    );
    const parsed = new Map<
      string,
      { references: Array<string>; solution: boolean; buildInfo: string; emitsInto?: string }
    >();
    const parse = Effect.fn(function* (config: string) {
      const known = parsed.get(config);
      if (known) return known;
      const result = yield* Effect.tryPromise({
        try: () => api.parseConfigFile(config),
        catch: (cause) =>
          new TypeScriptApiError({ message: `Failed to read ${relative(config)}`, cause }),
      });
      const references = (result.projectReferences ?? []).map((reference) =>
        reference.path.endsWith(".json")
          ? path.normalize(reference.path)
          : path.join(reference.path, "tsconfig.json"),
      );
      const { tsBuildInfoFile, outDir, rootDir, noEmit, declarationDir } = result.options;
      const stem = config.slice(0, -path.extname(config).length);
      const emitted = !outDir
        ? stem
        : rootDir
          ? path.resolve(outDir, path.relative(rootDir, stem))
          : path.join(outDir, path.basename(stem));
      const value = {
        references,
        solution: result.fileNames.length === 0,
        buildInfo: tsBuildInfoFile ?? `${emitted}.tsbuildinfo`,
        ...(noEmit ? {} : { emitsInto: declarationDir ?? outDir ?? path.dirname(config) }),
      };
      parsed.set(config, value);
      return value;
    });

    const inherited = new Map<string, Array<string>>();
    const inheritedBy = (config: string): Effect.Effect<Array<string>, TypeScriptApiError> =>
      Effect.gen(function* () {
        const known = inherited.get(config);
        if (known) return known;
        const read = yield* Effect.tryPromise({
          try: () => api.readConfigFile(config),
          catch: (cause) =>
            new TypeScriptApiError({ message: `Failed to read ${relative(config)}`, cause }),
        });
        const raw = yield* decodeExtends(read.config).pipe(
          Effect.mapError(
            (cause) => new TypeScriptApiError({ message: `Invalid ${relative(config)}`, cause }),
          ),
        );
        const parents = [raw.extends ?? []]
          .flat()
          .filter((specifier) => specifier.startsWith("."))
          .map((specifier) => path.resolve(path.dirname(config), specifier))
          .map((file) => (path.extname(file) === "" ? `${file}.json` : file));
        const files = [
          ...parents,
          ...(yield* Effect.forEach(parents, (parent) => inheritedBy(parent))).flat(),
        ];
        inherited.set(config, files);
        return files;
      });

    const entries: Array<string> = [];
    const collect = (config: string): Effect.Effect<void, TypeScriptApiError | OutOfSync> =>
      Effect.gen(function* () {
        if (isDistilled(config)) return;
        const { references, solution } = yield* parse(config);
        const owner = ownerOf(config);
        const spans =
          solution && references.some((reference) => ownerOf(reference) !== owner || !owner);
        if (spans) return yield* Effect.forEach(references, collect, { discard: true });
        if (!owner) {
          return yield* fail(`${relative(config)} is in no workspace package.`);
        }
        if (!entries.includes(config)) entries.push(config);
      });
    yield* collect(path.join(root, "tsconfig.json"));

    const within = (project: Project, file: string) =>
      path.relative(project.directory, file).split(path.sep).join("/");
    const tasks = new Map<string, Task>();
    const keyOf = (project: Project, name: string) => `${project.name}#${name}`;
    for (const config of entries) {
      const project = ownerOf(config)!;
      const name = separateTasks[relative(project.directory)]?.[within(project, config)] ?? CHECK;
      const key = keyOf(project, name);
      const task = tasks.get(key) ?? { project, name, entries: [], configs: new Set<string>() };
      task.entries.push(config);
      tasks.set(key, task);
    }

    const taskOf = new Map<string, Task>();
    for (const task of tasks.values()) for (const entry of task.entries) taskOf.set(entry, task);
    const edges: Array<{ from: Task; config: string; to: string }> = [];
    for (const task of tasks.values()) {
      const pending = [...task.entries];
      while (pending.length > 0) {
        const config = pending.pop()!;
        if (task.configs.has(config)) continue;
        task.configs.add(config);
        const claimed = taskOf.get(config);
        if (claimed && claimed !== task) {
          return yield* fail(
            `${relative(config)} is built by both ${keyOf(claimed.project, claimed.name)} and ${keyOf(task.project, task.name)}.`,
          );
        }
        taskOf.set(config, task);
        for (const reference of (yield* parse(config)).references) {
          const local =
            !isDistilled(reference) &&
            ownerOf(reference) === task.project &&
            (taskOf.get(reference) ?? task) === task;
          if (local) pending.push(reference);
          else edges.push({ from: task, config, to: reference });
        }
      }
    }

    const turbo = yield* decodeTurbo(yield* fs.readFileString(path.join(root, "turbo.json")));
    const definitionOf = (task: Task) =>
      turbo.tasks[keyOf(task.project, task.name)] ?? turbo.tasks[task.name];
    const captures = (task: Task, file: string) => {
      const outputs = definitionOf(task)?.outputs ?? [];
      const matches = (glob: string) => matchesGlob(within(task.project, file), glob);
      return (
        file.startsWith(task.project.directory + path.sep) &&
        outputs.some((glob) => !glob.startsWith("!") && matches(glob)) &&
        !outputs.some((glob) => glob.startsWith("!") && matches(glob.slice(1)))
      );
    };
    const byName = new Map([...projects.values()].map((project) => [project.name, project]));
    const reached = new Map<Project, ReadonlySet<Project>>();
    const dependenciesOf = (project: Project): ReadonlySet<Project> => {
      const known = reached.get(project);
      if (known) return known;
      const all = new Set<Project>();
      reached.set(project, all);
      for (const name of project.dependencies) {
        const dependency = byName.get(name);
        if (!dependency) continue;
        all.add(dependency);
        for (const further of dependenciesOf(dependency)) all.add(further);
      }
      return all;
    };
    const emitted = yield* emittedDistilled(root);
    const problems: Array<string> = [];
    const bundled = new Set(yield* bundledDistilled(root));
    const kept = [...emitted.keys()].filter((name) => name !== "core" && !bundled.has(name));
    const keptOutput = (name: string) => `${distilledPackages}/${name}/lib/**`;
    const emitOutputs = turbo.tasks[EMIT]?.outputs ?? [];
    for (const name of kept) {
      if (!emitOutputs.includes(keptOutput(name))) {
        problems.push(
          `${EMIT} must list "${keptOutput(name)}" in its outputs: bundle-lib leaves that package's JavaScript as emitted.`,
        );
      }
    }
    for (const name of bundled) {
      if (emitOutputs.includes(keptOutput(name))) {
        problems.push(
          `${EMIT} must not list "${keptOutput(name)}" in its outputs: bundle-lib rewrites that package's JavaScript.`,
        );
      }
    }

    const { ignorePatterns } = (yield* Effect.tryPromise({
      try: () => import(pathToFileURL(path.join(root, LINT_CONFIG)).href),
      catch: (cause) => new LintConfigError({ message: `Failed to load ${LINT_CONFIG}`, cause }),
    }).pipe(
      Effect.flatMap(decodeLintConfig),
      Effect.mapError(
        (cause) => new LintConfigError({ message: `Failed to read ${LINT_CONFIG}`, cause }),
      ),
    )).default;
    const tracked = (yield* spawner.string(
      yield* platformCommand(
        "git",
        ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        { cwd: root },
      ),
    )).split("\0");
    const linted = new Set<Project>();
    const unowned: Array<string> = [];
    for (const file of tracked) {
      if (!LINTED_EXTENSIONS.has(path.extname(file))) continue;
      if (ignorePatterns.some((pattern) => matchesGlob(file, pattern))) continue;
      const owner = ownerOf(path.join(root, file));
      if (owner) linted.add(owner);
      else unowned.push(file);
    }
    const topOf = (file: string) => file.split("/")[0]!;
    const skipped = [
      ...new Set([...linted].map((project) => topOf(relative(project.directory)))),
    ].sort();
    for (const file of unowned) {
      if (skipped.includes(topOf(file))) {
        problems.push(
          `${file} is in no workspace package and ${LINT_ROOT} skips ${topOf(file)}/**, so nothing lints it.`,
        );
      }
    }
    for (const project of linted) {
      for (const other of linted) {
        if (other.directory.startsWith(project.directory + path.sep)) {
          problems.push(
            `${relative(other.directory)} is linted twice: by its own ${LINT} and by ${relative(project.directory)}'s.`,
          );
        }
      }
      const dependsOn = (turbo.tasks[keyOf(project, LINT)] ?? turbo.tasks[LINT])?.dependsOn ?? [];
      for (const dependency of [`^${CHECK}`, EMIT]) {
        if (!dependsOn.includes(dependency)) {
          problems.push(
            `${keyOf(project, LINT)} must depend on ${dependency}: type-aware rules pass silently without the declarations it writes.`,
          );
        }
      }
    }
    const providers: Array<Project> = [];
    for (const directory of yield* providerPackages(path.join(root, "packages"))) {
      const project = projects.get(directory);
      if (!project) {
        problems.push(`${relative(directory)} has a Providers.ts but is not a workspace package.`);
        continue;
      }
      providers.push(project);
      const dependsOn =
        (turbo.tasks[keyOf(project, LINT_PROVIDERS)] ?? turbo.tasks[LINT_PROVIDERS])?.dependsOn ??
        [];
      for (const dependency of [`^${CHECK}`, EMIT]) {
        if (!dependsOn.includes(dependency)) {
          problems.push(`${keyOf(project, LINT_PROVIDERS)} must depend on ${dependency}.`);
        }
      }
    }
    const rootLintInputs = turbo.tasks[`//#${LINT_ROOT}`]?.inputs;
    if (!rootLintInputs) problems.push(`turbo.json defines no inputs for //#${LINT_ROOT}.`);
    for (const top of rootLintInputs ? skipped : []) {
      if (!rootLintInputs?.includes(`!${top}/**`)) {
        problems.push(`//#${LINT_ROOT} skips ${top}/**: add "!${top}/**" to its inputs.`);
      }
    }

    for (const task of tasks.values()) {
      const key = keyOf(task.project, task.name);
      const definition = definitionOf(task);
      if (!definition) {
        problems.push(`turbo.json defines no task for ${key}.`);
        continue;
      }
      if (turbo.tasks[keyOf(task.project, BUILD)] && !definition.dependsOn?.includes(BUILD)) {
        problems.push(`${key} must depend on ${BUILD}, which writes the same build output.`);
      }
      const inputs = new Set(definition.inputs ?? []);
      const outside = new Set(
        (yield* Effect.forEach([...task.configs], inheritedBy))
          .flat()
          .filter((file) => !file.startsWith(task.project.directory + path.sep)),
      );
      for (const file of outside) {
        const input = `$TURBO_ROOT$/${relative(file)}`;
        if (!inputs.has(input)) {
          problems.push(`${key} extends ${relative(file)}: add "${input}" to its inputs.`);
        }
      }
      for (const config of task.configs) {
        const { buildInfo, solution, emitsInto } = yield* parse(config);
        if (solution) continue;
        const build = turbo.tasks[keyOf(task.project, BUILD)];
        const emitted = emitsInto && path.join(emitsInto, "index.d.ts");
        const built =
          emitted &&
          captures({ ...task, name: BUILD }, emitted) &&
          definition.dependsOn?.includes(BUILD);
        if (emitted && !built && !captures(task, emitted)) {
          problems.push(
            `${key} emits into ${relative(emitsInto)}, which its outputs do not match${build ? ` (nor ${BUILD}'s)` : ""}.`,
          );
        }
        if (!captures(task, buildInfo)) {
          problems.push(`${key} writes ${relative(buildInfo)}, which its outputs do not match.`);
        }
        for (const other of tasks.values()) {
          if (other !== task && captures(other, buildInfo)) {
            problems.push(
              `${keyOf(other.project, other.name)} must not match ${relative(buildInfo)} in its outputs: ${key} writes it.`,
            );
          }
        }
      }
    }
    for (const { from, config, to } of edges) {
      const key = keyOf(from.project, from.name);
      const dependsOn = definitionOf(from)?.dependsOn ?? [];
      const reference = `${relative(config)} references ${relative(to)}`;
      if (isDistilled(to)) {
        const name = path.relative(distilledRoot, to).split(path.sep)[0]!;
        if (!emitted.has(name)) {
          problems.push(`${reference}, which ${EMIT} does not emit: depend on its package.`);
        } else if (!dependsOn.includes(EMIT)) {
          problems.push(`${reference}: ${key} must depend on ${EMIT}.`);
        }
        continue;
      }
      const target = taskOf.get(to);
      if (!target) {
        problems.push(`${reference}, which the root tsconfig.json does not reach.`);
        continue;
      }
      const ordered =
        target.project === from.project
          ? dependsOn.includes(target.name)
          : dependsOn.includes(keyOf(target.project, target.name)) ||
            (target.name === CHECK &&
              dependsOn.includes(`^${CHECK}`) &&
              dependenciesOf(from.project).has(target.project));
      if (!ordered) {
        problems.push(
          `${reference}, but ${key} does not run after ${keyOf(target.project, target.name)}: make ${target.project.name} a dependency of ${from.project.name}, or add the task to its dependsOn.`,
        );
      }
    }
    if (problems.length > 0) {
      return yield* fail(
        `turbo.json and the workspace disagree:\n${problems.map((problem) => `  ${problem}`).join("\n")}`,
      );
    }

    const expected = new Map<Project, Record<string, string>>();
    for (const task of tasks.values()) {
      const configs = task.entries.map((entry) => within(task.project, entry));
      const build =
        configs.length === 1 && configs[0] === "tsconfig.json"
          ? "tsrs -b"
          : `tsrs -b ${configs.join(" ")}`;
      const also =
        task.name === CHECK ? (unreferencedChecks[relative(task.project.directory)] ?? []) : [];
      const scripts = expected.get(task.project) ?? {};
      scripts[task.name] = [build, ...also].join(" && ");
      expected.set(task.project, scripts);
    }

    for (const project of linted) {
      const scripts = expected.get(project) ?? {};
      scripts[LINT] = `oxlint -c ${within(project, path.join(root, LINT_CONFIG))}`;
      expected.set(project, scripts);
    }
    for (const project of providers) {
      const scripts = expected.get(project) ?? {};
      scripts[LINT_PROVIDERS] = `node ${within(project, path.join(root, LINT_PROVIDERS_SCRIPT))} .`;
      expected.set(project, scripts);
    }
    expected.set(rootProject, {
      [LINT_ROOT]: [
        `oxlint -c ${LINT_CONFIG}`,
        ...skipped.map((top) => `--ignore-pattern '${top}/**'`),
      ].join(" "),
    });

    const names = new Set([...expected.values()].flatMap((scripts) => Object.keys(scripts)));
    const collisions = foreign.flatMap((project) =>
      Object.keys(project.scripts)
        .filter((name) => names.has(name))
        .map(
          (name) =>
            `  ${project.name} has its own ${name} script, which \`turbo run ${name}\` would run.`,
        ),
    );
    if (collisions.length > 0) {
      return yield* fail(`Generated task names are taken:\n${collisions.join("\n")}`);
    }

    const stale: Array<Project> = [];
    for (const project of [rootProject, ...projects.values()]) {
      const wanted = expected.get(project) ?? {};
      const current = Object.fromEntries(
        Object.entries(project.scripts).filter(([name]) => project.generated(name)),
      );
      const same =
        Object.keys(current).length === Object.keys(wanted).length &&
        Object.entries(wanted).every(([name, script]) => current[name] === script);
      if (!same) stale.push(project);
    }

    if (check) {
      if (stale.length > 0) {
        return yield* fail(
          `Generated task scripts are out of date in:\n${stale
            .map((project) => `  ${relative(path.join(project.directory, "package.json"))}`)
            .join("\n")}\nRun \`pnpm tasks:sync\` and commit the result.`,
        );
      }
      return yield* Console.log(
        `Generated task scripts are up to date (${tasks.size} ${CHECK}, ${linted.size} ${LINT}, ${providers.length} ${LINT_PROVIDERS}).`,
      );
    }

    const written: Array<string> = [];
    for (const project of stale) {
      const file = path.join(project.directory, "package.json");
      const raw = yield* decodeRaw(yield* fs.readFileString(file));
      const wanted = expected.get(project) ?? {};
      const scripts = {
        ...Object.fromEntries(
          Object.entries(project.scripts).filter(
            ([name]) => !project.generated(name) || name in wanted,
          ),
        ),
        ...wanted,
      };
      const manifest = Object.fromEntries(
        Object.entries({ ...raw, scripts }).filter(
          ([key]) => key !== "scripts" || Object.keys(scripts).length > 0,
        ),
      );
      yield* fs.writeFileString(file, JSON.stringify(manifest, null, 2) + "\n");
      written.push(relative(file));
    }
    for (let start = 0; start < written.length; start += FORMAT_BATCH_SIZE) {
      const exitCode = yield* spawner.exitCode(
        yield* platformCommand(
          "pnpm",
          [
            "exec",
            "oxfmt",
            "--disable-nested-config",
            ...written.slice(start, start + FORMAT_BATCH_SIZE),
          ],
          { cwd: root, stdin: "inherit", stdout: "inherit", stderr: "inherit" },
        ),
      );
      if (exitCode !== 0) {
        return yield* Effect.fail(new Error(`oxfmt exited with code ${exitCode}`));
      }
    }
    yield* Console.log(
      `Wrote ${written.length} package.json files (${tasks.size} ${CHECK}, ${linted.size} ${LINT}, ${providers.length} ${LINT_PROVIDERS}).`,
    );
  }, Effect.scoped),
).pipe(Command.withDescription("Derive every package's generated task scripts"));

const FORMAT_BATCH_SIZE = 40;

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
