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
const CHECK_EXAMPLES = `${CHECK}:examples`;
const EXAMPLES = "examples";
const EXAMPLES_CONFIG = `${EXAMPLES}/tsconfig.json`;
const LINT = "check:lint";
const LINT_GROUPS = ["packages/aws", "packages/gcp"];
const lintGroup = (directory: string) => `${LINT}:${directory.split("/").at(-1)}`;
const LINT_PROVIDERS = "lint:providers";
const LINT_PROVIDERS_SCRIPT = "scripts/lint-providers.ts";
const LINT_CONFIG = "oxlint.config.ts";
const EMIT = "//#distilled:emit";
const BUILD = "build:package";
const CHECK_ALL = "check";
const CHECK_STATIC = "check:static";
const CHECK_TESTS = "check:tests";
const CHECK_TESTS_SITE = "check:tests:docs";
const TEST = "check:test";
const SITE = "docs:check:site";
const DOMAIN = `${TEST}:domain`;
const DOMAIN_PACKAGE = "packages/integration-tests";
const DOMAIN_SUITE = "test/Domain";
const DOMAIN_SHARDS = [
  ["Backfill.test.ts"],
  ["Rewrite.test.ts", "Cycles"],
  [
    "DurableObjects.test.ts",
    "DecisionDurableObjects.test.ts",
    "View.test.ts",
    "LiveReads.test.ts",
    "ReadInterrupt.test.ts",
    "VaultSql.test.ts",
  ],
];
const DOMAIN_REST = `${DOMAIN}:rest`;
const domainShard = (index: number) => `${DOMAIN}:${index + 1}`;
const domainShards = [...DOMAIN_SHARDS.map((_, index) => domainShard(index)), DOMAIN_REST];
const THREADS = "RAYON_NUM_THREADS=2";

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
    name === CHECK ||
    name.startsWith(`${CHECK}:`) ||
    name === LINT ||
    name === LINT_PROVIDERS ||
    name === DOMAIN ||
    name.startsWith(`${DOMAIN}:`),
  root: (name: string) =>
    name === CHECK_EXAMPLES ||
    name === LINT ||
    name.startsWith(`${LINT}:`) ||
    name === LINT_PROVIDERS,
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
      env: Schema.String.pipe(Schema.Array, Schema.optionalKey),
      passThroughEnv: Schema.String.pipe(Schema.Array, Schema.optionalKey),
    }),
  ),
});
const decodeTurbo = Schema.decodeUnknownEffect(Schema.fromJsonString(Turbo));
const decodeTaskRecords = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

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
      Flag.withDescription("Fail if any generated task is out of date"),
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

    const turboFile = path.join(root, "turbo.json");
    const turboText = yield* fs.readFileString(turboFile);
    const turbo = yield* decodeTurbo(turboText);
    const rootKey = (name: string) => `//#${name}`;
    const isExample = (project: Project) => relative(project.directory).startsWith(`${EXAMPLES}/`);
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
    const lintedFiles: Array<{ readonly file: string; readonly owner: Project | undefined }> = [];
    for (const file of tracked) {
      if (!LINTED_EXTENSIONS.has(path.extname(file))) continue;
      if (ignorePatterns.some((pattern) => matchesGlob(file, pattern))) continue;
      const owner = ownerOf(path.join(root, file));
      if (owner) linted.add(owner);
      lintedFiles.push({ file, owner });
    }
    const leftOut = (inputs: ReadonlyArray<string>, file: string) =>
      inputs.find((glob) => glob.startsWith("!") && matchesGlob(file, glob.slice(1)));
    const rootLintInputs = turbo.tasks[rootKey(LINT)]?.inputs;
    if (!rootLintInputs) problems.push(`turbo.json defines no inputs for ${rootKey(LINT)}.`);
    const unhashed = new Map<string, string>();
    for (const { file, owner } of lintedFiles) {
      const key = owner ? keyOf(owner, LINT) : rootKey(LINT);
      const inputs = owner
        ? ((turbo.tasks[key] ?? turbo.tasks[LINT])?.inputs ?? [])
        : (rootLintInputs ?? []);
      const glob = leftOut(inputs, owner ? within(owner, path.join(root, file)) : file);
      if (glob && !unhashed.has(`${key} ${glob}`)) {
        unhashed.set(
          `${key} ${glob}`,
          `${file} is linted, but ${key} leaves it out of its inputs with "${glob}".`,
        );
      }
    }
    problems.push(...unhashed.values());
    const topOf = (file: string) => file.split("/")[0]!;
    const tops = [
      ...new Set([...linted].map((project) => topOf(relative(project.directory)))),
    ].sort();
    for (const top of rootLintInputs ? tops : []) {
      if (!rootLintInputs?.includes(`!${top}/**`)) {
        problems.push(
          `${rootKey(LINT)} would rerun on every change under ${top}/: add "!${top}/**" to its inputs.`,
        );
      }
    }
    for (const project of linted) {
      const definition = turbo.tasks[keyOf(project, LINT)] ?? turbo.tasks[LINT];
      if (!definition?.inputs?.includes("$TURBO_DEFAULT$")) {
        problems.push(`${keyOf(project, LINT)} must list "$TURBO_DEFAULT$" in its inputs.`);
      }
      for (const dependency of [`^${CHECK}`, EMIT]) {
        if (!definition?.dependsOn?.includes(dependency)) {
          problems.push(
            `${keyOf(project, LINT)} must depend on ${dependency}: type-aware rules pass silently without the declarations it writes.`,
          );
        }
      }
    }
    const groupOf = (project: Project) =>
      LINT_GROUPS.find(
        (directory) =>
          relative(project.directory) === directory ||
          relative(project.directory).startsWith(`${directory}/`),
      );
    for (const directory of LINT_GROUPS) {
      if (![...linted].some((project) => groupOf(project) === directory)) {
        problems.push(
          `${rootKey(lintGroup(directory))} lints ${directory}, which holds no linted package.`,
        );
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
    const domainProject = projects.get(path.join(root, DOMAIN_PACKAGE));
    if (!domainProject) {
      return yield* fail(`${DOMAIN_PACKAGE} is not a workspace package.`);
    }
    const domainSuite = `${DOMAIN_PACKAGE}/${DOMAIN_SUITE}`;
    const domainFiles = tracked.filter(
      (file) =>
        file.startsWith(`${domainSuite}/`) &&
        (file.endsWith(".test.ts") || file.endsWith(".test.tsx")),
    );
    const domainEntries = DOMAIN_SHARDS.flatMap((entries, index) =>
      entries.map((entry) => ({
        shard: domainShard(index),
        entry,
        files: domainFiles.filter(
          (file) =>
            file === `${domainSuite}/${entry}` || file.startsWith(`${domainSuite}/${entry}/`),
        ),
      })),
    );
    for (const { shard, entry, files } of domainEntries) {
      if (files.length === 0) {
        problems.push(`${shard} names ${domainSuite}/${entry}, which holds no test file.`);
      }
    }
    for (const file of domainFiles) {
      const shards = domainEntries.filter(({ files }) => files.includes(file));
      if (shards.length > 1) {
        problems.push(
          `${file} runs ${shards.length} times: ${shards.map(({ shard, entry }) => `${shard} names ${entry}`).join(", ")}.`,
        );
      }
    }
    const domainCarrier = turbo.tasks[keyOf(domainProject, DOMAIN)];
    if (!domainCarrier?.inputs) {
      problems.push(
        `turbo.json defines no inputs for ${keyOf(domainProject, DOMAIN)}, which carries them for ${domainShards.join(", ")}.`,
      );
    }
    const exampleOutputs = new Set<string>();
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
      if (isExample(task.project) && task.name !== CHECK) {
        problems.push(
          `${key} is under ${EXAMPLES}/, where ${rootKey(CHECK_EXAMPLES)} builds everything.`,
        );
      }
      for (const config of task.configs) {
        const { buildInfo, solution, emitsInto } = yield* parse(config);
        if (solution) continue;
        if (isExample(task.project)) {
          const inside = (file: string) => file.startsWith(task.project.directory + path.sep);
          if (!inside(buildInfo) || (emitsInto && !inside(emitsInto))) {
            problems.push(
              `${relative(config)} writes outside ${relative(task.project.directory)}, which ${rootKey(CHECK_EXAMPLES)} cannot list as an output.`,
            );
            continue;
          }
          exampleOutputs.add(relative(buildInfo));
          if (emitsInto) exampleOutputs.add(`${relative(emitsInto)}/**`);
          continue;
        }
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
          if (other !== task && !isExample(other.project) && captures(other, buildInfo)) {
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
    const examples = [...tasks.values()].filter((task) => isExample(task.project));
    for (const task of tasks.values()) {
      if (isExample(task.project)) continue;
      const configs = task.entries.map((entry) => within(task.project, entry));
      const build =
        configs.length === 1 && configs[0] === "tsconfig.json"
          ? "tsrs -b"
          : `tsrs -b ${configs.join(" ")}`;
      const also =
        task.name === CHECK ? (unreferencedChecks[relative(task.project.directory)] ?? []) : [];
      const scripts = expected.get(task.project) ?? {};
      scripts[task.name] = [build, ...also].map((step) => `${THREADS} ${step}`).join(" && ");
      expected.set(task.project, scripts);
    }

    const rootScripts: Record<string, string> = {
      [CHECK_EXAMPLES]: `cd ${EXAMPLES} && ${THREADS} tsrs -b`,
      [LINT]: [
        `${THREADS} oxlint -c ${LINT_CONFIG}`,
        ...LINT_GROUPS.map((directory) => `--ignore-pattern '${directory}/**'`),
      ].join(" "),
      ...Object.fromEntries(
        LINT_GROUPS.map((directory) => [
          lintGroup(directory),
          `${THREADS} oxlint -c ${LINT_CONFIG} ${directory}`,
        ]),
      ),
      [LINT_PROVIDERS]: `node ${LINT_PROVIDERS_SCRIPT}`,
    };
    expected.set(rootProject, rootScripts);
    const runDomain = (args: ReadonlyArray<string>) => `alchemy-test ${args.join(" ")} --retry 0`;
    expected.set(domainProject, {
      ...expected.get(domainProject),
      ...Object.fromEntries(
        DOMAIN_SHARDS.map((entries, index) => [
          domainShard(index),
          runDomain(entries.map((entry) => `${DOMAIN_SUITE}/${entry}`)),
        ]),
      ),
      [DOMAIN_REST]: runDomain([
        DOMAIN_SUITE,
        ...DOMAIN_SHARDS.flat().map((entry) => `--exclude ${DOMAIN_SUITE}/${entry}`),
      ]),
    });
    const tasksRunBy = (name: string): ReadonlyArray<string> => {
      const [bin, verb, ...rest] = (rootProject.scripts[name] ?? "").split(" ");
      const named = rest.filter((word) => !word.startsWith("-"));
      return bin === "pnpm" && verb ? [...tasksRunBy(verb), ...named] : named;
    };
    const all = tasksRunBy(CHECK_ALL);
    const isTest = (name: string) => name === TEST || name.startsWith(`${TEST}:`);
    const tests = all.filter(isTest);
    const halves: Record<string, ReadonlyArray<string>> = {
      [CHECK_STATIC]: all.filter((name) => !isTest(name) && name !== SITE),
      [CHECK_TESTS]: tests,
      [CHECK_TESTS_SITE]: [...tests, SITE],
    };
    const uncovered = [
      ...[...Object.keys(rootScripts), ...domainShards]
        .filter((name) => !all.includes(name))
        .map((name) => `${CHECK_ALL} does not run ${name}.`),
      ...(all.includes(DOMAIN)
        ? [`${CHECK_ALL} runs ${DOMAIN}, which only carries the inputs of its shards.`]
        : []),
      ...(all.includes(SITE) ? [] : [`${CHECK_ALL} does not run ${SITE}.`]),
      ...Object.entries(halves).flatMap(([script, expectedTasks]) => {
        const run = tasksRunBy(script);
        return [
          ...expectedTasks
            .filter((name) => !run.includes(name))
            .map((name) => `${script} does not run ${name}, which ${CHECK_ALL} runs.`),
          ...run
            .filter((name) => !expectedTasks.includes(name))
            .map((name) => `${script} must not run ${name}.`),
        ];
      }),
    ];
    if (uncovered.length > 0) {
      return yield* fail(
        `The root check scripts disagree:\n${uncovered.map((line) => `  ${line}`).join("\n")}`,
      );
    }

    const examplesDirectory = path.join(root, EXAMPLES);
    const solution = {
      files: [],
      references: examples
        .flatMap((task) => task.entries)
        .map((entry) => `./${path.relative(examplesDirectory, entry).split(path.sep).join("/")}`)
        .sort()
        .map((reference) => ({ path: reference })),
    };
    const solutionFile = path.join(root, EXAMPLES_CONFIG);
    const solutionText = (yield* fs.exists(solutionFile))
      ? yield* fs.readFileString(solutionFile)
      : undefined;
    const solutionStale =
      solutionText === undefined ||
      JSON.stringify(yield* decodeJson(solutionText)) !== JSON.stringify(solution);

    const carriers = (members: Iterable<Project>, name: string) =>
      [...new Set([...members].map((project) => keyOf(project, name)))].sort();
    const owned: Record<string, Record<string, ReadonlyArray<string>>> = {
      [rootKey(CHECK_EXAMPLES)]: {
        dependsOn: carriers(
          examples.map((task) => task.project),
          CHECK,
        ),
        inputs: [EXAMPLES_CONFIG],
        outputs: [...exampleOutputs].sort(),
      },
      [rootKey(LINT)]: {
        dependsOn: carriers(
          [...linted].filter((project) => groupOf(project) === undefined),
          LINT,
        ),
      },
      ...Object.fromEntries(
        LINT_GROUPS.map((directory) => [
          rootKey(lintGroup(directory)),
          {
            dependsOn: carriers(
              [...linted].filter((project) => groupOf(project) === directory),
              LINT,
            ),
            inputs: [LINT_CONFIG],
            outputs: [],
          },
        ]),
      ),
      [rootKey(LINT_PROVIDERS)]: { dependsOn: carriers(providers, LINT_PROVIDERS) },
      ...Object.fromEntries(
        domainShards.map((name) => [
          keyOf(domainProject, name),
          {
            dependsOn: [DOMAIN],
            inputs: ["package.json"],
            outputs: [],
            env: domainCarrier?.env ?? [],
            passThroughEnv: domainCarrier?.passThroughEnv ?? [],
          },
        ]),
      ),
    };
    const turboRaw = yield* decodeRaw(turboText);
    const turboTasks = yield* decodeTaskRecords(turboRaw.tasks);
    const turboStale = Object.entries(owned).some(([key, fields]) =>
      Object.entries(fields).some(
        ([field, value]) => JSON.stringify(turboTasks[key]?.[field]) !== JSON.stringify(value),
      ),
    );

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

    const summary = `${tasks.size - examples.length} ${CHECK}, ${examples.length} projects in ${CHECK_EXAMPLES}, ${linted.size} packages under ${LINT}, ${providers.length} packages under ${LINT_PROVIDERS}, ${domainFiles.length} files in ${domainShards.length} ${DOMAIN} shards`;
    if (check) {
      const outdated = [
        ...stale.map((project) => relative(path.join(project.directory, "package.json"))),
        ...(turboStale ? ["turbo.json"] : []),
        ...(solutionStale ? [EXAMPLES_CONFIG] : []),
      ];
      if (outdated.length > 0) {
        return yield* fail(
          `Generated tasks are out of date in:\n${outdated
            .map((file) => `  ${file}`)
            .join("\n")}\nRun \`pnpm tasks:sync\` and commit the result.`,
        );
      }
      return yield* Console.log(`Generated tasks are up to date (${summary}).`);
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
    if (turboStale) {
      const next = Object.fromEntries(
        Object.entries(owned).map(([key, fields]) => [key, { ...turboTasks[key], ...fields }]),
      );
      yield* fs.writeFileString(
        turboFile,
        JSON.stringify({ ...turboRaw, tasks: { ...turboTasks, ...next } }, null, 2) + "\n",
      );
      written.push("turbo.json");
    }
    if (solutionStale) {
      yield* fs.writeFileString(solutionFile, JSON.stringify(solution, null, 2) + "\n");
      written.push(EXAMPLES_CONFIG);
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
    yield* Console.log(`Wrote ${written.length} files (${summary}).`);
  }, Effect.scoped),
).pipe(
  Command.withDescription(
    "Derive the generated task scripts, their turbo.json wiring and examples/tsconfig.json",
  ),
);

const FORMAT_BATCH_SIZE = 40;

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
