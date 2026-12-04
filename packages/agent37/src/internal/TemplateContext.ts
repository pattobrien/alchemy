import { selectDockerBuildContext } from "@alchemy.run/docker/BuildHash";
import { isInlineDockerfile, type InlineDockerfile } from "@alchemy.run/docker/Dockerfile";
import { computeStaticSourceHash } from "@alchemy.run/docker/ImageSource";
import { listFileSystemDirectory, walkIgnoring } from "alchemy/Util/Ignore";
import { tarGzipDirectory } from "alchemy/Util/tarGzip";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export interface TemplateContextSource {
  readonly context?: string;
  readonly dockerfile?: string | InlineDockerfile;
}

export class TemplateContextUnsupported extends Data.TaggedError(
  "Agent37.TemplateContextUnsupported",
)<{
  readonly path: string;
  readonly reason: string;
}> {
  override get message() {
    return `Agent37.Template cannot upload ${this.path}: ${this.reason}.`;
  }
}

export const templateContextHash = Effect.fn(function* (source: TemplateContextSource) {
  return yield* computeStaticSourceHash(source, "linux/amd64");
});

const stageInlineDockerfile = Effect.fn(function* (staging: string, dockerfile: InlineDockerfile) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (typeof dockerfile.content !== "string") {
    return yield* new TemplateContextUnsupported({
      path: "dockerfile",
      reason: "the inline Dockerfile content has not resolved",
    });
  }
  yield* fs.writeFileString(path.join(staging, "Dockerfile"), dockerfile.content);
});

const stageContextDirectory = Effect.fn(function* (
  staging: string,
  source: { readonly context?: string; readonly dockerfile?: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = path.resolve(source.context ?? ".");
  const selected = yield* selectDockerBuildContext({
    context,
    dockerfile:
      source.dockerfile !== undefined
        ? path.resolve(source.dockerfile)
        : path.join(context, "Dockerfile"),
  });
  const entries = yield* walkIgnoring({
    list: yield* listFileSystemDirectory(selected.context),
    rules: selected.rules,
    force: selected.force,
  });
  for (const entry of entries) {
    if (!selected.includes(entry.path)) continue;
    const from = path.join(selected.context, entry.path);
    const to = path.join(staging, entry.path);
    if (entry.type === "Directory") {
      yield* fs.makeDirectory(to, { recursive: true });
    } else if (entry.type === "File") {
      yield* fs.makeDirectory(path.dirname(to), { recursive: true });
      yield* fs.copyFile(from, to);
    } else if (entry.type === "SymbolicLink") {
      return yield* new TemplateContextUnsupported({
        path: from,
        reason: "symbolic links are not sent in a build context",
      });
    }
  }
  if (selected.dockerfilePath !== "Dockerfile") {
    yield* fs.writeFile(path.join(staging, "Dockerfile"), yield* fs.readFile(selected.dockerfile));
  }
});

export const packTemplateContext = Effect.fn(function* (source: TemplateContextSource) {
  const fs = yield* FileSystem.FileSystem;
  const staging = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-agent37-template-" });
  if (source.dockerfile !== undefined && isInlineDockerfile(source.dockerfile)) {
    yield* stageInlineDockerfile(staging, source.dockerfile);
  } else {
    yield* stageContextDirectory(staging, {
      context: source.context,
      dockerfile: source.dockerfile,
    });
  }
  return yield* tarGzipDirectory(staging, { preserveMode: true });
});
