import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const RunSummary = Schema.Struct({
  tasks: Schema.Array(
    Schema.Struct({
      hash: Schema.String,
      cache: Schema.Struct({ status: Schema.String }),
    }),
  ),
});
const decodeRunSummary = Schema.decodeUnknownEffect(Schema.fromJsonString(RunSummary));

const ARTIFACT = ".tar.zst";

const command = Command.make(
  "prune-turbo-cache",
  {
    cache: Flag.String("cache-dir").pipe(
      Flag.withDescription("Turbo's local cache directory"),
      Flag.withDefault(".turbo/cache"),
    ),
    runs: Flag.String("runs-dir").pipe(
      Flag.withDescription("Directory of turbo run summaries"),
      Flag.withDefault(".turbo/runs"),
    ),
  },
  Effect.fn(function* ({ cache, runs }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const summaries = (yield* fs.readDirectory(runs)).filter((name) => name.endsWith(".json"));
    const tasks = (yield* Effect.forEach(
      summaries,
      Effect.fnUntraced(function* (name) {
        const text = yield* fs.readFileString(path.join(runs, name));
        return (yield* decodeRunSummary(text)).tasks;
      }),
    )).flat();
    const used = new Set(tasks.map((task) => task.hash));

    yield* fs.makeDirectory(cache, { recursive: true });
    const files = yield* fs.readDirectory(cache);
    const stale = files.filter((name) => !used.has(name.slice(0, name.search(/[-.]/))));
    yield* Effect.forEach(stale, (name) => fs.remove(path.join(cache, name)), { concurrency: 16 });

    const stored = new Set(
      files
        .filter((name) => name.endsWith(ARTIFACT))
        .map((name) => name.slice(0, -ARTIFACT.length)),
    );
    const added = tasks.filter((task) => task.cache.status === "MISS" && stored.has(task.hash));
    const changed = added.length > 0;

    yield* Console.log(
      `${used.size} task hashes used, ${added.length} new artifacts, ${stale.length} stale files removed.`,
    );
    const output = yield* Config.String("GITHUB_OUTPUT").pipe(Config.option);
    if (Option.isSome(output)) {
      yield* fs.writeFileString(output.value, `changed=${changed}\n`, { flag: "a" });
    }
  }),
).pipe(Command.withDescription("Trim turbo's local cache to the artifacts this job used"));

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
