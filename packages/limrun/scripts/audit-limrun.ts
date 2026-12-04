import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

type Category = "resource-lifecycle" | "binding" | "event-source" | "internal";

interface Operation {
  module: string;
  name: string;
  category: Category;
  implemented: boolean;
}

const LIFECYCLE = [
  /^(create|get|list|update|delete)(Macos|Ios|Android|Xcode|Gradle)Instances?$/,
  /^(get|list|delete)(Ios|Xcode|Gradle)Snapshots?$/,
  /^(put|get|list|update|delete)Assets?$/,
  /^(get|put)XcodeInstanceCache$/,
  /^(create|get|list|update|delete)Secrets?$/,
  /^(create|list|update|delete)Tunnels?$/,
  /^rotateTunnelToken$/,
];
const INTERNAL = [/Analytics$/, /^exchangeToken$/];
const EVENT_SOURCE = [/Webhooks?$/];

const classify = (module: string, name: string): Category => {
  if (module === "macos") return "binding";
  if (INTERNAL.some((p) => p.test(name))) return "internal";
  if (EVENT_SOURCE.some((p) => p.test(name))) return "event-source";
  if (LIFECYCLE.some((p) => p.test(name))) return "resource-lifecycle";
  return "binding";
};

const readTree = Effect.fn(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(dir))) return "";
  const files = yield* fs.readDirectory(dir, { recursive: true });
  const sources = yield* Effect.forEach(
    files.filter((file) => file.endsWith(".ts")),
    (file) => fs.readFileString(path.join(dir, file)),
  );
  return sources.join("\n");
});

const audit = Effect.fn(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..", "..", "..");
  const servicesDir = path.join(root, "submodules/distilled/packages/limrun/src/services");
  const packageDir = path.join(root, "packages/limrun/src");
  const testsDir = path.join(root, "packages/integration-tests/test/Limrun");

  const modules = (yield* fs.readDirectory(servicesDir))
    .filter((file) => file.endsWith(".ts") && file !== "index.ts")
    .map((file) => file.replace(/\.ts$/, ""))
    .sort();
  const packageSource = yield* readTree(packageDir);
  const testSource = yield* readTree(testsDir);

  const operations: Operation[] = [];
  for (const module of modules) {
    const content = yield* fs.readFileString(path.join(servicesDir, `${module}.ts`));
    const regex = /^export const ([a-z][A-Za-z0-9]*): API\.(?:Paginated)?OperationMethod</gm;
    for (const match of content.matchAll(regex)) {
      const name = match[1];
      operations.push({
        module,
        name,
        category: classify(module, name),
        implemented: new RegExp(`\\b${name}\\b`).test(packageSource),
      });
    }
  }

  const bindingDescribes = [
    ...testSource.matchAll(/describe\(\s*["']([A-Z][A-Za-z0-9.]+)["']/g),
  ].map((match) => match[1]);

  return {
    servicesDir,
    packageDir,
    packageExists: yield* fs.exists(packageDir),
    testsDir,
    modules,
    operations,
    bindingDescribes: [...new Set(bindingDescribes)].sort(),
  };
});

type Report = Effect.Success<ReturnType<typeof audit>>;

const CATEGORIES: Category[] = ["resource-lifecycle", "binding", "event-source", "internal"];

const format = (report: Report): string => {
  const lines: string[] = [];
  lines.push(`LIMRUN AUDIT`);
  lines.push(`Distilled modules: ${report.modules.join(", ")} (${report.servicesDir})`);
  lines.push(
    `Package:           ${report.packageExists ? report.packageDir : `${report.packageDir} (missing)`}`,
  );
  lines.push(`Binding describes: ${report.bindingDescribes.length} in ${report.testsDir}`);
  for (const module of report.modules) {
    const ops = report.operations.filter((op) => op.module === module);
    lines.push("");
    lines.push(`── ${module}: ${ops.length} operations`);
    for (const category of CATEGORIES) {
      const inCategory = ops.filter((op) => op.category === category);
      const done = inCategory.filter((op) => op.implemented).length;
      lines.push(
        `  ${category.padEnd(19)} ${String(inCategory.length).padStart(3)} (${done} used)`,
      );
    }
    for (const category of CATEGORIES) {
      const inCategory = ops.filter((op) => op.category === category);
      if (inCategory.length === 0) continue;
      lines.push("");
      lines.push(`  ${category}:`);
      for (const op of inCategory) lines.push(`    ${op.implemented ? "✓" : "○"} ${op.name}`);
    }
  }
  return lines.join("\n");
};

const command = Command.make(
  "audit-limrun",
  {
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the report as JSON"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({ json }) {
    const report = yield* audit();
    yield* Console.log(json ? JSON.stringify(report, null, 2) : format(report));
  }),
).pipe(Command.withDescription("Classify distilled Limrun operations and report coverage"));

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
