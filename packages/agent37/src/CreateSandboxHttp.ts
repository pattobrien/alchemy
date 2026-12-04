import type * as sandbox from "@distilled.cloud/agent37/sandbox";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Agent37Bindings from "./Agent37Bindings.ts";
import { CreateSandbox, type CreateSandboxOptions, type SandboxesClient } from "./CreateSandbox.ts";
import { ALCHEMY_METADATA_PREFIX } from "./internal/Ownership.ts";
import {
  makeSandboxHandle,
  resolveSandboxOperations,
  untilRunning,
} from "./internal/SandboxHandle.ts";
import { SandboxNotOwned } from "./SandboxClient.ts";
import type { Template } from "./Template.ts";

/** The template `CreateSandbox()` creates from when it is given none. */
export const DEFAULT_SANDBOX_TEMPLATE = "agent37-base";

const GONE = new Set<sandbox.InstanceStatus>(["deleting", "deleted"]);

const parseOwner = (json: string): Record<string, string> => {
  try {
    return JSON.parse(json || "{}");
  } catch {
    return {};
  }
};

/**
 * HTTP implementation of {@link CreateSandbox}: Agent37's Sandbox API with
 * the workspace key the stack deploys with. Agent37 has no scoped keys, so
 * the host can reach every sandbox in the workspace. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Cloudflare Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const sandboxes = yield* Agent37.CreateSandbox();
 *   // ...
 * }).pipe(Effect.provide(Agent37.CreateSandboxHttp))
 * ```
 *
 * @layer
 * @product Sandbox
 * @provides Agent37.CreateSandbox
 */
export const CreateSandboxHttp = Layer.effect(
  CreateSandbox,
  Effect.gen(function* () {
    const ops = yield* resolveSandboxOperations;
    const bind = yield* Agent37Bindings.Bind;
    return Effect.fn("Agent37.CreateSandbox")(function* (base?: Template) {
      const binding = `CreateSandbox(${base?.LogicalId ?? DEFAULT_SANDBOX_TEMPLATE})`;
      let hostOwner = "{}";
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`Agent37.CreateSandbox(${base})`();
        const host = yield* Binding.Host;
        const stack = yield* Effect.serviceOption(Stack);
        if (host !== undefined && Option.isSome(stack)) {
          hostOwner = JSON.stringify({
            [`${ALCHEMY_METADATA_PREFIX}stack`]: stack.value.name,
            [`${ALCHEMY_METADATA_PREFIX}stage`]: stack.value.stage,
            [`${ALCHEMY_METADATA_PREFIX}id`]: host.LogicalId,
          });
        }
      }
      const boundOwner = yield* Output.named(Output.literal(hostOwner), "AGENT37_SANDBOX_OWNER");
      const owner = Effect.map(boundOwner, (json) => ({
        ...parseOwner(json),
        [`${ALCHEMY_METADATA_PREFIX}binding`]: binding,
      }));
      const templateName = base === undefined ? undefined : yield* base.name;

      const isOwned = (instance: sandbox.Instance, expected: Record<string, string>) =>
        Object.entries(expected).every(([key, value]) => instance.metadata?.[key] === value);

      const owned = Effect.fn("Agent37.CreateSandbox.get")(function* (sandboxId: string) {
        const instance = yield* ops.getInstance({ id: sandboxId });
        const expected = yield* owner;
        if (!isOwned(instance, expected)) return yield* new SandboxNotOwned({ sandboxId });
        return instance;
      });

      const client: SandboxesClient = {
        create: Effect.fn("Agent37.CreateSandbox.create")(function* (
          options: CreateSandboxOptions = {},
        ) {
          let template = DEFAULT_SANDBOX_TEMPLATE;
          if (templateName !== undefined) template = yield* templateName;
          const ownerMetadata = yield* owner;
          const created = yield* ops.createInstance({
            ...options,
            template,
            metadata: { ...options.metadata, ...ownerMetadata },
          });
          const running = yield* untilRunning(ops, created);
          return makeSandboxHandle(ops, running, owner);
        }),
        connect: (sandboxId) =>
          Effect.map(owned(sandboxId), (instance) => makeSandboxHandle(ops, instance, owner)),
        get: owned,
        list: Effect.fn("Agent37.CreateSandbox.list")(function* () {
          const expected = yield* owner;
          const { data } = yield* ops.listInstances({});
          return data.filter(
            (instance) => !GONE.has(instance.status) && isOwned(instance, expected),
          );
        }),
        delete: Effect.fn("Agent37.CreateSandbox.delete")(function* (sandboxId: string) {
          const instance = yield* owned(sandboxId).pipe(
            Effect.catchTag("ResourceNotFound", () => Effect.succeed(undefined)),
          );
          if (instance === undefined) return;
          yield* ops
            .deleteInstance({ id: sandboxId })
            .pipe(Effect.catchTag("ResourceNotFound", () => Effect.void));
        }),
      };
      return client;
    });
  }),
);
