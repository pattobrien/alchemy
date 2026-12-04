import * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { ALCHEMY_LABEL_PREFIX } from "../Labels.ts";
import type { Providers } from "../Providers.ts";

export const BINDING_LABEL = `${ALCHEMY_LABEL_PREFIX}binding`;

export interface DevboxBindingOwnerProps {
  /** Logical id of the host the binding is on. */
  host: string;
  /** The binding's label value. */
  binding: string;
  /** The blueprint the binding creates from, so the owner goes before it. */
  blueprintId: string;
}

export interface DevboxBindingOwnerAttributes {
  stack: string;
  stage: string;
  host: string;
  binding: string;
}

export interface DevboxBindingOwner extends Resource<
  "NamespaceLabs.DevboxBindingOwner",
  DevboxBindingOwnerProps,
  DevboxBindingOwnerAttributes,
  never,
  Providers
> {}

/**
 * The devboxes one `CreateDevbox` binding creates at runtime. Deleting it
 * expires every devbox that carries the binding's labels.
 */
export const DevboxBindingOwner = Resource<DevboxBindingOwner>("NamespaceLabs.DevboxBindingOwner");

export const ownerLabelsOf = (owner: DevboxBindingOwnerAttributes): Record<string, string> => ({
  [`${ALCHEMY_LABEL_PREFIX}stack`]: owner.stack,
  [`${ALCHEMY_LABEL_PREFIX}stage`]: owner.stage,
  [`${ALCHEMY_LABEL_PREFIX}id`]: owner.host,
  [BINDING_LABEL]: owner.binding,
});

export const labelFilter = (labels: Record<string, string>) =>
  Object.entries(labels).map(([name, value]) => ({ anyOf: [{ name, value, op: "EQUAL" }] }));

const attributesOf = Effect.fn(function* (props: DevboxBindingOwnerProps) {
  const tags = yield* createInternalTags(props.host);
  return {
    stack: tags["alchemy::stack"],
    stage: tags["alchemy::stage"],
    host: props.host,
    binding: props.binding,
  } satisfies DevboxBindingOwnerAttributes;
});

export const DevboxBindingOwnerProvider = () =>
  Provider.succeed(DevboxBindingOwner, {
    stables: ["stack", "stage", "host", "binding"],
    list: () => Effect.succeed([]),
    read: Effect.fn(function* ({ output }) {
      return output;
    }),
    reconcile: Effect.fn(function* ({ news }) {
      return yield* attributesOf(news);
    }),
    delete: Effect.fn(function* ({ output }) {
      const devboxes = yield* Stream.runCollect(
        privateDevbox.list.items({ matchLabels: labelFilter(ownerLabelsOf(output)) }),
      );
      yield* Effect.forEach(
        Array.from(devboxes).filter((devbox) => devbox.destroyedAt === undefined),
        (devbox) => privateDevbox.expire({ name: devbox.name }),
        { concurrency: 4, discard: true },
      );
    }),
  });
