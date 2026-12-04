import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Exclusive, FileSuite, Hook, Suite, TestCase } from "../src/Model.ts";
import { makeFileSuite } from "../src/Model.ts";
import { collect } from "../src/Registry.ts";

export interface EmitOptions {
  readonly style: "vitest" | "bun";
  readonly locks: "process" | "threads";
  readonly collectOnly: boolean;
  readonly concurrentFiles: boolean;
  readonly timeout: number;
}

export const runtimeName = (): string =>
  process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.versions.node}`;

export const markRuntime = (role: "main" | "worker"): void => {
  const prefix = process.env.P_MARK;
  if (prefix) writeFileSync(`${prefix}.${role}`, runtimeName());
};

export const listTestFiles = (root: string, dirs: ReadonlyArray<string>): Array<string> => {
  const found: Array<string> = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(child);
      } else if (entry.name.endsWith(".test.ts")) found.push(child);
    }
  };
  for (const dir of dirs) walk(dir);
  return found.sort();
};

export const collectFile = async (
  file: string,
  load: () => Promise<unknown>,
): Promise<{ readonly root: FileSuite; readonly error?: unknown }> => {
  const root = makeFileSuite(file);
  try {
    await collect(
      file,
      async () => {
        await load();
        await new Promise<void>((resolve) => setImmediate(resolve));
      },
      root,
    );
    return { root };
  } catch (error) {
    return { root, error };
  }
};

const EXCLUSIVE_PERMITS = 1 << 20;
const wholeProcess = Semaphore.makeUnsafe(EXCLUSIVE_PERMITS);
const labelLocks = new Map<string, Semaphore.Semaphore>();
const labelLock = (label: string, permits: number): Semaphore.Semaphore => {
  let lock = labelLocks.get(label);
  if (lock === undefined) {
    lock = Semaphore.makeUnsafe(Math.max(1, Math.floor(permits)));
    labelLocks.set(label, lock);
  }
  return lock;
};

interface LockSpec {
  readonly whole: boolean;
  readonly labels: ReadonlyArray<{ readonly label: string; readonly permits: number }>;
}

const lockSpec = (exclusive: Exclusive | undefined): LockSpec => {
  const list = Array.isArray(exclusive) ? exclusive : [exclusive];
  const labels: Array<{ label: string; permits: number }> = [];
  let whole = false;
  for (const item of list) {
    if (item === true) whole = true;
    else if (typeof item === "string") labels.push({ label: item, permits: 1 });
    else if (typeof item === "object" && item !== null && "label" in item)
      labels.push({ label: item.label, permits: item.permits });
  }
  return { whole, labels };
};

const inProcess = <A, E>(spec: LockSpec, self: Effect.Effect<A, E>): Effect.Effect<A, E> => {
  if (spec.whole) return wholeProcess.withPermits(EXCLUSIVE_PERMITS)(self);
  return spec.labels.reduceRight(
    (inner, { label, permits }) => labelLock(label, permits).withPermits(1)(inner),
    wholeProcess.withPermits(1)(self),
  );
};

const acrossThreads = <A>(spec: LockSpec, run: () => Promise<A>): Promise<A> =>
  spec.labels.reduceRight<() => Promise<A>>(
    (inner, { label }) =>
      () =>
        navigator.locks.request(`alchemy-test:${label}`, inner) as Promise<A>,
    run,
  )();

export const makeEmitter = (api: any, options: EmitOptions) => {
  const bun = options.style === "bun";

  const execute = (
    exclusive: Exclusive | undefined,
    body: () => Effect.Effect<unknown, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    const spec = lockSpec(exclusive);
    return options.locks === "process"
      ? Effect.runPromise(inProcess(spec, Effect.suspend(body)), { signal })
      : acrossThreads(spec, () => Effect.runPromise(body(), { signal }));
  };

  const allHook = (hook: Hook) => () => execute(hook.exclusive, hook.body);
  const eachHook = (hook: Hook) =>
    bun
      ? () => execute(hook.exclusive, hook.body)
      : ({ signal }: { signal: AbortSignal }) => execute(hook.exclusive, hook.body, signal);
  const hookTimeout = (hook: Hook) => hook.timeout ?? (bun ? options.timeout : undefined);

  const emitTest = (node: TestCase, concurrent: boolean): void => {
    if (node.mode === "todo" || node.body === undefined) return void api.test.todo(node.name);
    const body = node.body;
    if (bun) {
      const run = () => execute(node.exclusive, body);
      const testOptions = {
        timeout: node.timeout ?? options.timeout,
        ...(node.retry ? { retry: node.retry } : {}),
      };
      const register =
        node.mode === "skip"
          ? api.test.skip
          : node.mode === "only"
            ? api.test.only
            : node.fails
              ? api.test.failing
              : concurrent
                ? api.test.concurrent
                : api.test;
      register(node.name, run, testOptions);
      return;
    }
    const testOptions = {
      timeout: node.timeout,
      retry: node.retry,
      fails: node.fails,
      tags: [...node.tags],
      concurrent,
      sequential: !concurrent,
    };
    const run = ({ signal }: { signal: AbortSignal }) => execute(node.exclusive, body, signal);
    if (node.mode === "skip") api.test.skip(node.name, testOptions, run);
    else if (node.mode === "only") api.test.only(node.name, testOptions, run);
    else api.test(node.name, testOptions, run);
  };

  const emitSuite = (suite: Suite): void => {
    for (const hook of suite.beforeAll) api.beforeAll(allHook(hook), hookTimeout(hook));
    for (const hook of suite.afterAll) api.afterAll(allHook(hook), hookTimeout(hook));
    for (const hook of suite.beforeEach) api.beforeEach(eachHook(hook), hookTimeout(hook));
    for (const hook of suite.afterEach) api.afterEach(eachHook(hook), hookTimeout(hook));
    for (const child of suite.children) {
      if (child.type === "test") {
        emitTest(child, !suite.sequential);
        continue;
      }
      const name = child.name || "(anonymous)";
      const body = () => emitSuite(child);
      const base =
        child.mode === "skip"
          ? api.describe.skip
          : child.mode === "only"
            ? api.describe.only
            : child.mode === "todo"
              ? api.describe.todo
              : undefined;
      if (bun) {
        (base ?? (child.sequential ? api.describe : api.describe.concurrent))(name, body);
      } else {
        (base ?? api.describe)(
          name,
          { concurrent: !suite.sequential, sequential: suite.sequential },
          body,
        );
      }
    }
  };

  const emitFile = (root: FileSuite): void => {
    for (const cleanup of root.cleanups) api.afterAll(allHook(cleanup), hookTimeout(cleanup));
    emitSuite(root);
  };

  const emitLoadFailure = (error: unknown): void => {
    const fail = () => {
      throw error;
    };
    if (bun) api.test("(load)", fail);
    else api.test("(load)", {}, fail);
  };

  const emitCollected = (
    collected: { readonly root: FileSuite; readonly error?: unknown },
    wrap: boolean,
  ): void => {
    const body = () =>
      collected.error === undefined ? emitFile(collected.root) : emitLoadFailure(collected.error);
    const name = collected.root.file;
    if (collected.error === undefined && options.collectOnly) return void api.describe.skip(name, body);
    if (!wrap) return body();
    if (bun) (options.concurrentFiles ? api.describe.concurrent : api.describe)(name, body);
    else api.describe(name, { concurrent: options.concurrentFiles }, body);
  };

  return { emitCollected };
};
