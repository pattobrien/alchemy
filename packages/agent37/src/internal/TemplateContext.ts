import { selectDockerBuildContext } from "@alchemy.run/docker/BuildHash";
import * as BuildPlan from "@alchemy.run/docker/BuildPlan";
import { isInlineDockerfile, type InlineDockerfile } from "@alchemy.run/docker/Dockerfile";
import { computeStaticSourceHash } from "@alchemy.run/docker/ImageSource";
import {
  createTemplateBuild,
  getTemplate,
  getTemplateBuild,
  getTemplateBuildLogs,
  startTemplateBuild,
  type StartTemplateBuildRequest,
  type TemplateBuild,
  type TemplateBuildErrorCode,
} from "@distilled.cloud/agent37/sandbox";
import { createPhysicalName } from "alchemy/PhysicalName";
import { listFileSystemDirectory, walkIgnoring } from "alchemy/Util/Ignore";
import { tarGzipDirectory } from "alchemy/Util/tarGzip";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { waitUntilSettled } from "./Settle.ts";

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

/** A cloud build ended `failed`. */
export class TemplateBuildFailed extends Data.TaggedError("Agent37.TemplateBuildFailed")<{
  readonly template: string;
  readonly buildId: string;
  readonly code: TemplateBuildErrorCode | undefined;
  readonly reason: string;
  readonly logs: string;
}> {
  override get message() {
    return `The build ${this.buildId} of template ${this.template} failed (${this.code ?? "unknown"}): ${this.reason}\n${this.logs}`;
  }
}

/** The upload of a build context to its presigned URL failed. */
export class TemplateContextUploadFailed extends Data.TaggedError(
  "Agent37.TemplateContextUploadFailed",
)<{
  readonly template: string;
  readonly status: number | undefined;
}> {
  override get message() {
    return `Uploading the build context of template ${this.template} failed${this.status === undefined ? "" : ` with status ${this.status}`}.`;
  }
}

export const generatedTemplateName = (id: string) =>
  createPhysicalName({
    id,
    lowercase: true,
    maxLength: 63,
    delimiter: "-",
    forbiddenPrefixes: ["agent37-", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"],
  });

export const isGeneratedTemplateName = (name: string) =>
  /-[a-z2-7]{16}$/.test(name) || (name.length === 63 && /[a-z2-7]{24}$/.test(name));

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
    const dockerfile = yield* fs.readFile(selected.dockerfile);
    yield* fs.writeFile(path.join(staging, "Dockerfile"), dockerfile);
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

export const packPlanContext = Effect.fn(function* (plan: BuildPlan.BuildPlan) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const staging = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-agent37-program-" });
  yield* fs.writeFileString(path.join(staging, "Dockerfile"), BuildPlan.render(plan));
  for (const file of plan.files) {
    const to = path.join(staging, file.path);
    yield* fs.makeDirectory(path.dirname(to), { recursive: true });
    const contents = yield* BuildPlan.readContextFile(file);
    yield* fs.writeFile(to, contents);
  }
  return yield* tarGzipDirectory(staging, { preserveMode: true });
});

const buildLogTail = Effect.fn(function* (buildId: string) {
  let data = "";
  let offset = 0;
  for (let chunk = 0; chunk < 50; chunk++) {
    const page = yield* getTemplateBuildLogs({ id: buildId, offset });
    data += page.data;
    if (page.data.length === 0 || page.offset <= offset) break;
    offset = page.offset;
  }
  return data.trimEnd().split("\n").slice(-40).join("\n");
});

const BUILD_POLL_SPACING = "5 seconds";
const BUILD_POLL_TIMES = (45 * 60) / 5;

export interface TemplateBuildInput {
  readonly name: string;
  readonly tarball: Uint8Array;
  readonly defaultPort?: number;
  readonly description?: string;
  readonly secrets?: StartTemplateBuildRequest["secrets"];
  readonly registryAuth?: StartTemplateBuildRequest["registry_auth"];
}

export const runTemplateBuild = Effect.fn(function* (input: TemplateBuildInput) {
  const created = yield* createTemplateBuild({
    name: input.name,
    size_bytes: input.tarball.byteLength,
    default_port: input.defaultPort,
    description: input.description,
  });
  const uploadUrl = Redacted.isRedacted(created.upload_url)
    ? Redacted.value(created.upload_url)
    : created.upload_url;
  const http = yield* HttpClient.HttpClient;
  yield* http
    .execute(HttpClientRequest.put(uploadUrl).pipe(HttpClientRequest.bodyUint8Array(input.tarball)))
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.mapError(
        (error) =>
          new TemplateContextUploadFailed({
            template: input.name,
            status: error.response?.status,
          }),
      ),
    );
  yield* startTemplateBuild({
    id: created.id,
    secrets: input.secrets,
    registry_auth: input.registryAuth,
  }).pipe(
    Effect.retry({
      while: (error) => error._tag === "BuildConflict",
      schedule: Schedule.spaced("10 seconds"),
      times: 6,
    }),
  );
  const finished: TemplateBuild = yield* waitUntilSettled({
    resource: `the build ${created.id} of template ${input.name}`,
    observe: getTemplateBuild({ id: created.id }),
    settled: (build) => build.status === "succeeded" || build.status === "failed",
    state: (build) => build.status,
    spacing: BUILD_POLL_SPACING,
    times: BUILD_POLL_TIMES,
  });
  if (finished.status === "failed") {
    const tail = yield* Effect.result(buildLogTail(created.id));
    return yield* new TemplateBuildFailed({
      template: input.name,
      buildId: created.id,
      code: finished.error?.code,
      reason: finished.error?.message ?? "no reason given",
      logs: Result.getOrElse(tail, () => ""),
    });
  }
});

export const publishedTemplate = (name: string) =>
  getTemplate({ name }).pipe(
    Effect.retry({
      while: (error) => error._tag === "ResourceNotFound",
      schedule: Schedule.spaced("2 seconds"),
      times: 10,
    }),
  );
