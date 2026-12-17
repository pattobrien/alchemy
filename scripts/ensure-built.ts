import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Argument, Command } from "effect/cli";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { command as platformCommand } from "./package-build.ts";

const packages = ["cloudflare-runtime", "frontend-frameworks"] as const;

const command = Command.make(
  "ensure-built",
  {
    packages: Argument.Literals("package", packages).pipe(
      Argument.withDescription("Packages to build (defaults to all output-consumed packages)"),
      Argument.atLeast(0),
    ),
  },
  Effect.fn(function* ({ packages: selected }) {
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner;
    const exitCode = yield* spawner.exitCode(
      yield* platformCommand(
        "pnpm",
        [
          "exec",
          "turbo",
          "run",
          "//#distilled:bundle",
          ...(selected.length > 0 ? selected : packages).map(
            (name) => `@alchemy.run/${name}#build:package`,
          ),
        ],
        {
          cwd: path.resolve(import.meta.dirname, ".."),
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit",
        },
      ),
    );
    if (exitCode !== 0) {
      return yield* Effect.fail(new Error(`turbo exited with code ${exitCode}`));
    }
  }),
).pipe(
  Command.withDescription("Build the distilled SDKs and the packages consumed from build output"),
);

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
