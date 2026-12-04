import path from "node:path";

const env = process.env;

export default {
  resolve: {
    tsconfigPaths: true,
    conditions: ["bun"],
  },
  ssr: {
    resolve: { conditions: ["bun"] },
  },
  test: {
    root: env.P_ROOT ?? process.cwd(),
    include: env.P_INCLUDE ? env.P_INCLUDE.split(",") : ["test/**/*.test.ts"],
    runner: path.resolve(import.meta.dirname, "runner.ts"),
    globalSetup: [path.resolve(import.meta.dirname, "global.ts")],
    pool: env.P_POOL ?? "threads",
    isolate: false,
    maxWorkers: env.P_WORKERS ? Number(env.P_WORKERS) : undefined,
    maxConcurrency: env.P_CONCURRENCY ? Number(env.P_CONCURRENCY) : undefined,
    strictTags: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
};
