// Regenerate every package's export maps (see `exports.generate` in
// package-build.ts) without compiling anything: each package's
// `scripts/build.ts` runs in exports-only mode.
//
//   node scripts/sync-exports.ts           rewrite the package.json files
//   node scripts/sync-exports.ts --check   fail if any of them is out of date, or
//                                          if package source or an example
//                                          imports another package's internal
//   node scripts/sync-exports.ts --check --only maps|imports
//                                          run one of the two checks
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

class InvalidManifest extends Data.TaggedError("InvalidManifest")<{
  readonly path: string;
  readonly cause: unknown;
}> {}

const run = Effect.fn(function* (
  command: string,
  args: Array<string>,
  cwd: string,
  env: Record<string, string> = {},
) {
  const spawner = yield* ChildProcessSpawner;
  return yield* spawner.exitCode(
    ChildProcess.make(command, args, {
      cwd,
      env,
      extendEnv: true,
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
});

const command = Command.make(
  "sync-exports",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription(
        "Fail if any export map is out of date, or if package source or an example imports another package's internal",
      ),
      Flag.withDefault(false),
    ),
    only: Flag.Literals("only", ["maps", "imports"]).pipe(
      Flag.withDescription("With --check, run one of its two checks"),
      Flag.optional,
    ),
  },
  Effect.fn(function* ({ check, only }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.resolve(import.meta.dirname, "..");
    const packages = path.join(root, "packages");
    const selected = Option.getOrUndefined(only);

    const directories: Array<string> = [];
    for (const name of (yield* fs.readDirectory(packages)).sort()) {
      if (yield* fs.exists(path.join(packages, name, "scripts", "build.ts"))) {
        directories.push(name);
      }
    }

    if (!check || selected !== "imports") {
      const failed = (yield* Effect.forEach(
        directories,
        Effect.fnUntraced(function* (name) {
          const exitCode = yield* run("node", ["scripts/build.ts"], path.join(packages, name), {
            PACKAGE_BUILD_EXPORTS_ONLY: check ? "check" : "1",
          });
          return exitCode === 0 ? [] : [name];
        }),
        { concurrency: 8 },
      )).flat();
      if (failed.length > 0) {
        return yield* Effect.fail(
          new Error(
            check
              ? `Package exports are out of date in:\n${failed
                  .map((name) => `  packages/${name}/package.json`)
                  .join("\n")}\nRun \`pnpm exports:sync\` and commit the result.`
              : `Export sync failed in: ${failed.map((name) => `packages/${name}`).join(", ")}`,
          ),
        );
      }
      if (check) yield* Console.log("Package exports are up to date.");
    }

    if (check && selected !== "maps") {
      // Packages whose published export maps block everything named `internal`.
      const blocking = (yield* Effect.forEach(
        directories,
        Effect.fnUntraced(function* (name) {
          const text = yield* fs.readFileString(path.join(packages, name, "package.json"));
          const manifest = yield* Effect.try({
            try: () =>
              JSON.parse(text) as {
                name: string;
                publishConfig?: { exports?: Record<string, unknown> };
              },
            catch: (cause) => new InvalidManifest({ path: `packages/${name}/package.json`, cause }),
          });
          return Object.values(manifest.publishConfig?.exports ?? {}).includes(null)
            ? [manifest.name.replaceAll(".", String.raw`\.`)]
            : [];
        }),
      )).flat();
      // Published packages block `internal/` and `internal.ts`, so only tests may reach into them.
      const found = yield* run(
        "git",
        [
          "grep",
          "-nE",
          `"(${blocking.join("|")})/([^"]*/)?internal[/"]`,
          "--",
          "packages/*/src/**",
          "examples",
          ":(exclude,glob)examples/**/test/**",
        ],
        root,
      );
      if (found === 0) {
        return yield* Effect.fail(
          new Error(
            "Package source and examples must not import another package's internal/ or internal.ts.",
          ),
        );
      }
      yield* Console.log("No package source or example imports another package's internal.");
    }
  }),
).pipe(Command.withDescription("Regenerate every package's export maps"));

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
