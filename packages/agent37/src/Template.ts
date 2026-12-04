import type { InlineDockerfile } from "@alchemy.run/docker/Dockerfile";
import type { RegistryImageSource } from "@alchemy.run/docker/ImageSource";
import { validateImageSource } from "@alchemy.run/docker/ImageSource";
import {
  createTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  updateTemplate,
  type Template as ObservedTemplate,
  type TemplateScope,
  type TemplateStatus,
  type UpdateTemplateRequest,
} from "@distilled.cloud/agent37/sandbox";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { waitUntilSettled } from "./internal/Settle.ts";
import {
  generatedTemplateName,
  isGeneratedTemplateName,
  packTemplateContext,
  publishedTemplate,
  runTemplateBuild,
  templateContextHash,
} from "./internal/TemplateContext.ts";
import type { Providers } from "./Providers.ts";

/** A registry login, used once to copy a private image and never stored by Agent37. */
export interface TemplateRegistryLogin {
  /** The registry username. */
  username: string;
  /** The registry password or access token; on GHCR, a token with `read:packages`. */
  password: Redacted.Redacted<string>;
}

/** Inputs to a cloud build that Agent37 uses for that build only and never stores. */
export interface TemplateBuildOptions {
  /**
   * Build secrets, keyed by id. A `RUN --mount=type=secret,id=<id>` step
   * reads one from `/run/secrets/<id>`. Secrets never enter the image, and
   * changing one does not start a new build.
   */
  secrets?: Record<string, Redacted.Redacted<string>>;
  /** Logins for private `FROM` images, keyed by registry host, such as `registry.acme.com`. */
  registryAuth?: Record<string, TemplateRegistryLogin>;
}

export interface TemplateProps {
  /**
   * The template's name, which instances are created from. 2 to 63
   * characters: lowercase letters, digits and hyphens, starting with a
   * letter, without the reserved `agent37-` prefix. Unique per workspace.
   * Changing it replaces the template.
   *
   * @default a name generated from the stack, stage and logical id
   */
  name?: string;
  /**
   * A fully qualified `linux/amd64` registry image of at most 15 GB, such
   * as `docker.io/library/node:24-slim`. Agent37 copies it into private
   * storage once, so pin a tag or digest: pushing the same tag again
   * changes nothing. A new reference publishes a new revision in place.
   * Exclusive with `context` and `dockerfile`.
   */
  image?: RegistryImageSource["image"];
  /**
   * Build context directory for a cloud build, relative to where the
   * deploy runs. Agent37 builds the image on its own machines, so the
   * deploy needs no Docker daemon. `.dockerignore` is honoured. A changed
   * file publishes a new revision. Exclusive with `image`.
   *
   * @default "." when `dockerfile` is a path
   */
  context?: string;
  /**
   * The Dockerfile for a cloud build: a path relative to where the deploy
   * runs, or inline content (`Dockerfile.inline` from
   * `@alchemy.run/docker/Dockerfile`), built in an empty context.
   * Exclusive with `image`.
   *
   * @default `${context}/Dockerfile`
   */
  dockerfile?: string | InlineDockerfile;
  /** Build secrets and `FROM` logins for a cloud build. */
  build?: TemplateBuildOptions;
  /**
   * The login for a private `image`. Sent again with every new `image`;
   * changing only the login does not copy the image again.
   */
  registryAuth?: TemplateRegistryLogin;
  /** A free-text description. */
  description?: string;
  /**
   * The port the bare instance URL `https://{instanceId}.agent37.app`
   * routes to. `22022` is reserved for SSH.
   *
   * @default 3737
   */
  defaultPort?: number;
  /**
   * The command instances run, replacing the image's `ENTRYPOINT` and
   * `CMD`, as an array of arguments. Changing it publishes a new revision.
   * A cloud build cannot set it, so the first build of a template with an
   * `entrypoint` publishes two revisions: the build, then the command.
   *
   * @default the image's own command
   */
  entrypoint?: string[];
  /**
   * Whether other workspaces can create instances from the template.
   *
   * @default false
   */
  public?: boolean;
}

export interface TemplateAttributes {
  /** The template's name. */
  name: string;
  /** `workspace` for templates you register, `system` for built-in `agent37-` templates. */
  scope: TemplateScope;
  /** `ready`, or `saving` / `failed` for a snapshot of an instance. `undefined` on system templates. */
  status: TemplateStatus | undefined;
  /**
   * The published revision. Every new image, entrypoint or cloud build
   * increments it, so an instance that depends on it moves to the new
   * release. `undefined` on system templates.
   */
  revision: number | undefined;
  /** The registry reference, for registry-born and system templates. `undefined` for a cloud build. */
  imageRef: string | undefined;
  /** The `sha256:` digest of the image instances run. `undefined` on system templates. */
  imageDigest: string | undefined;
  /** The description. */
  description: string | undefined;
  /** The declared default port, or `undefined` for the `3737` fallback. */
  defaultPort: number | undefined;
  /** The command override, or `undefined` when the image decides. */
  entrypoint: string[] | undefined;
  /** Whether other workspaces can create instances from the template. */
  public: boolean;
  /** Content hash of the cloud-build context and Dockerfile. `undefined` for a registry image. */
  sourceHash: string | undefined;
}

/** Props for {@link Template.lookup}: a template this stack doesn't manage, by name. */
export interface TemplateLookup {
  /** A system template such as `agent37-base`, a workspace template, or `{workspaceId}/{name}`. */
  name: string;
}

export interface Template extends Resource<
  "Agent37.Template",
  TemplateProps,
  TemplateAttributes,
  never,
  Providers,
  TemplateLookup
> {}

/**
 * An Agent37 template: the image an instance runs.
 *
 * Register a registry `image`, or build one in Agent37's cloud from a
 * `context` and `dockerfile`; set exactly one. A deploy builds again only
 * when the context's content hash changes. A new image, a new build and a
 * new `entrypoint` publish a new `revision` under the same name; the other
 * settings update in place.
 *
 * Agent37 templates carry no labels, so Alchemy recognises its templates
 * by name. A generated name embeds the resource's instance id and is always
 * Alchemy's. An explicit `name` that already exists outside the stack's
 * state fails the deploy unless the resource is adopted. `alchemy nuke`
 * deletes the workspace templates whose names end in the suffix Alchemy
 * generates, and leaves explicitly named ones alone.
 *
 * ### Registering a Registry Image
 * **Example:** A stock image with a command
 * ```typescript
 * const web = yield* Agent37.Template("Web", {
 *   image: "docker.io/library/node:24-slim",
 *   entrypoint: ["node", "-e", "require('http').createServer((_, res) => res.end('ok')).listen(8080)"],
 *   defaultPort: 8080,
 * });
 * ```
 *
 * **Example:** A private image
 * ```typescript
 * const agent = yield* Agent37.Template("Agent", {
 *   image: "ghcr.io/acme/agent:1.4.2",
 *   registryAuth: { username: "acme", password: yield* Config.Redacted("GHCR_TOKEN") },
 * });
 * ```
 *
 * ### Building in the Cloud
 * **Example:** A Dockerfile and its context
 * ```typescript
 * const agent = yield* Agent37.Template("Agent", {
 *   context: "./agent",
 *   description: "Hermes with our CLI",
 * });
 * ```
 *
 * **Example:** An inline Dockerfile
 * ```typescript
 * import * as Dockerfile from "@alchemy.run/docker/Dockerfile";
 *
 * const tools = yield* Agent37.Template("Tools", {
 *   dockerfile: Dockerfile.inline`
 *     FROM ghcr.io/agent37-platform/hermes-base:latest
 *     USER root
 *     RUN apt-get update && apt-get install -y ripgrep
 *     USER node
 *   `,
 * });
 * ```
 *
 * **Example:** Build secrets
 * ```typescript
 * const app = yield* Agent37.Template("App", {
 *   context: "./app",
 *   build: { secrets: { GITHUB_TOKEN: yield* Config.Redacted("GITHUB_TOKEN") } },
 * });
 * ```
 *
 * ### Referencing a Template the Stack Doesn't Manage
 * **Example:** A system template
 * ```typescript
 * const hermes = Agent37.Template.lookup({ name: "agent37-hermes" });
 * ```
 *
 * @resource
 * @product Agent37
 */
export const Template = Resource<Template>("Agent37.Template");

/** A template declares neither `image` nor `context` / `dockerfile`. */
export class TemplateSourceRequired extends Data.TaggedError("Agent37.TemplateSourceRequired")<{
  readonly id: string;
}> {
  override get message() {
    return `Agent37.Template '${this.id}' needs a source: set 'image', or 'context' / 'dockerfile'.`;
  }
}

export { TemplateBuildFailed, TemplateContextUploadFailed } from "./internal/TemplateContext.ts";

/** A template reads `failed` instead of `ready`. */
export class TemplateNotReady extends Data.TaggedError("Agent37.TemplateNotReady")<{
  readonly template: string;
  readonly status: string;
}> {
  override get message() {
    return `Template ${this.template} is ${this.status}, not ready.`;
  }
}

type TemplateSource =
  | { readonly kind: "image"; readonly image: string }
  | { readonly kind: "context" };

const validateSource = Effect.fn(function* (id: string, props: TemplateProps) {
  yield* validateImageSource(id, props);
  const source: TemplateSource | undefined =
    props.image !== undefined
      ? { kind: "image", image: props.image }
      : props.context !== undefined || props.dockerfile !== undefined
        ? { kind: "context" }
        : undefined;
  if (source === undefined) return yield* new TemplateSourceRequired({ id });
  return source;
});

const templateName = (id: string, name: string | undefined) =>
  name !== undefined ? Effect.succeed(name) : generatedTemplateName(id);

const observeTemplate = (name: string) =>
  getTemplate({ name }).pipe(
    Effect.map((template): ObservedTemplate | undefined => template),
    Effect.catchTag("ResourceNotFound", () => Effect.undefined),
  );

const toAttributes = (
  template: ObservedTemplate,
  sourceHash: string | undefined,
): TemplateAttributes => ({
  name: template.name,
  scope: template.scope,
  status: template.status,
  revision: template.revision ?? undefined,
  imageRef: template.image_ref,
  imageDigest: template.image_digest,
  description: template.description ?? undefined,
  defaultPort: template.default_port ?? undefined,
  entrypoint: template.entrypoint ?? undefined,
  public: template.public ?? false,
  sourceHash,
});

const runBuild = Effect.fn(function* (name: string, props: TemplateProps) {
  const tarball = yield* Effect.scoped(packTemplateContext(props));
  yield* runTemplateBuild({
    name,
    tarball,
    defaultPort: props.defaultPort,
    description: props.description,
    secrets: props.build?.secrets,
    registryAuth: props.build?.registryAuth,
  });
});

const updateFields = (
  source: TemplateSource,
  props: TemplateProps,
  live: ObservedTemplate,
): Omit<UpdateTemplateRequest, "name"> => {
  const fields: Omit<UpdateTemplateRequest, "name"> = {};
  if (source.kind === "image" && source.image !== live.image_ref) {
    fields.image_ref = source.image;
    fields.registry_auth = props.registryAuth;
  }
  if ((props.description ?? "") !== (live.description ?? "")) {
    fields.description = props.description ?? "";
  }
  if ((props.defaultPort ?? null) !== (live.default_port ?? null)) {
    fields.default_port = props.defaultPort ?? null;
  }
  if (!deepEqual(props.entrypoint ?? null, live.entrypoint ?? null)) {
    fields.entrypoint = props.entrypoint ?? null;
  }
  if ((props.public ?? false) !== (live.public ?? false)) {
    fields.public = props.public ?? false;
  }
  return fields;
};

const awaitReady = (template: ObservedTemplate) =>
  template.status === "saving"
    ? waitUntilSettled({
        resource: `template ${template.name}`,
        observe: getTemplate({ name: template.name }),
        settled: (live) => live.status !== "saving",
        state: (live) => live.status ?? "unknown",
        spacing: "5 seconds",
        times: 24,
      })
    : Effect.succeed(template);

export const TemplateProvider = () =>
  Provider.succeed(Template, {
    stables: ["name", "scope"],

    diff: Effect.fn(function* ({ id, news, output }) {
      if (!isResolved(news)) return undefined;
      const source = yield* validateSource(id, news);
      if (output === undefined) return undefined;
      if (news.name !== undefined && news.name !== output.name) {
        return { action: "replace" } as const;
      }
      if (source.kind !== (output.imageRef === undefined ? "context" : "image")) {
        return news.name !== undefined && news.name === output.name
          ? ({ action: "replace", deleteFirst: true } as const)
          : ({ action: "replace" } as const);
      }
      if (source.kind === "context") {
        const sourceHash = yield* templateContextHash(news);
        if (sourceHash !== output.sourceHash) return { action: "update" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const name = output?.name ?? (yield* templateName(id, olds.name));
      const live = yield* observeTemplate(name);
      if (live === undefined) return undefined;
      const attributes = toAttributes(live, output?.sourceHash);
      return output !== undefined || olds.name === undefined
        ? attributes
        : unownedUnlessPrevious(attributes, previous, "name");
    }),

    lookup: Effect.fn(function* ({ name }) {
      const live = yield* observeTemplate(name);
      return live === undefined ? undefined : toAttributes(live, undefined);
    }),

    reconcile: Effect.fn(function* ({ id, news, output, session }) {
      const source = yield* validateSource(id, news);
      const name = output?.name ?? (yield* templateName(id, news.name));

      let live = yield* observeTemplate(name);
      let sourceHash: string | undefined;
      if (source.kind === "image") {
        if (live === undefined) {
          live = yield* createTemplate({
            name,
            image_ref: source.image,
            registry_auth: news.registryAuth,
            description: news.description,
            default_port: news.defaultPort,
            entrypoint: news.entrypoint,
            public: news.public,
          }).pipe(Effect.catchTag("TemplateConflict", () => getTemplate({ name })));
        }
      } else {
        sourceHash = yield* templateContextHash(news);
        if (live === undefined || sourceHash === undefined || sourceHash !== output?.sourceHash) {
          yield* session.note(`Building template ${name}...`);
          yield* runBuild(name, news);
          live = yield* publishedTemplate(name);
        }
      }

      const fields = updateFields(source, news, live);
      if (Object.keys(fields).length > 0) {
        live = yield* updateTemplate({ name, ...fields });
      }

      const ready = yield* awaitReady(live);
      if (ready.status === "failed") {
        return yield* new TemplateNotReady({ template: name, status: ready.status });
      }
      return toAttributes(ready, sourceHash);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* deleteTemplate({ name: output.name }).pipe(
        Effect.catchTag("ResourceNotFound", () => Effect.void),
      );
    }),

    list: () =>
      listTemplates({}).pipe(
        Effect.map((response) =>
          response.data
            .filter(
              (template) =>
                template.scope === "workspace" && isGeneratedTemplateName(template.name),
            )
            .map((template) => toAttributes(template, undefined)),
        ),
      ),
  });
