import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export const hasProviders = Effect.fn(function* (packageDirectory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const src = path.join(packageDirectory, "src");
  if (!(yield* fs.exists(src))) return false;
  const files = yield* fs.readDirectory(src, { recursive: true });
  return files.some((file) => path.basename(file) === "Providers.ts");
});

/** Workspace packages with a `Providers.ts` anywhere under `src`. */
export const providerPackages = Effect.fn(function* (packagesRoot: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directories = (yield* fs.readDirectory(packagesRoot)).map((name) =>
    path.join(packagesRoot, name),
  );
  const found = yield* Effect.filter(directories, hasProviders, { concurrency: 16 });
  return found.sort((a, b) => a.localeCompare(b));
});
