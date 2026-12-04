import * as api from "vitest";
import path from "node:path";
import { collectFile, listTestFiles, makeEmitter, markRuntime } from "./emit.ts";

const root = process.env.P_ROOT ?? process.cwd();

markRuntime("worker");

const emitter = makeEmitter(api, {
  style: "bun",
  locks: "process",
  collectOnly: process.env.P_COLLECT === "1",
  concurrentFiles: process.env.P_BUN_CONCURRENT === "1",
  timeout: 120_000,
});

for (const file of listTestFiles(root, (process.env.P_AGG_DIRS ?? "test").split(","))) {
  emitter.emitCollected(
    await collectFile(file, () => import(path.resolve(root, file))),
    true,
  );
}
