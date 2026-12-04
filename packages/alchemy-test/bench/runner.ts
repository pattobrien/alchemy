import path from "node:path";
import { collectFile, listTestFiles, makeEmitter, markRuntime } from "./emit.ts";

const api = await import(process.env.P_VITEST ?? "vitest");
const aggregated = process.env.P_AGG === "1";

markRuntime("worker");

const emitter = makeEmitter(api, {
  style: "vitest",
  locks: aggregated ? "process" : "threads",
  collectOnly: process.env.P_COLLECT === "1",
  concurrentFiles: true,
  timeout: 120_000,
});

export default class AlchemyVitestRunner extends api.TestRunner {
  collectOne(filepath: string) {
    return collectFile(path.relative(this.config.root, filepath), () =>
      super.importFile(filepath, "collect"),
    );
  }

  async importFile(filepath: string, source: "collect" | "setup"): Promise<unknown> {
    if (source !== "collect") return super.importFile(filepath, source);
    if (!filepath.endsWith(".agg.ts")) {
      emitter.emitCollected(await this.collectOne(filepath), false);
      return undefined;
    }
    const dirs = (process.env.P_AGG_DIRS ?? "test").split(",");
    for (const file of listTestFiles(this.config.root, dirs)) {
      emitter.emitCollected(await this.collectOne(path.resolve(this.config.root, file)), true);
    }
    return undefined;
  }
}
