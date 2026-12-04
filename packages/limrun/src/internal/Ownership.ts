import { createInternalTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";

const INTERNAL_PREFIX = "alchemy::";

/** Labels as Limrun returns them. */
export type Labels = Readonly<Record<string, string | undefined>> | null | undefined;

/** The prefix Alchemy's ownership labels share. */
export const ALCHEMY_LABEL_PREFIX = "alchemy.";

/** The label holding the engine's per-generation instance id. */
export const GENERATION_LABEL = `${ALCHEMY_LABEL_PREFIX}instance`;

/** `alchemy::stack` → `alchemy.stack`. */
export const toLabelKey = (key: string) =>
  key.startsWith(INTERNAL_PREFIX)
    ? `${ALCHEMY_LABEL_PREFIX}${key.slice(INTERNAL_PREFIX.length)}`
    : key;

/** This resource's ownership labels: `alchemy.stack`, `alchemy.stage`, `alchemy.id`. */
export const ownershipLabels = Effect.fn(function* (id: string) {
  const tags = yield* createInternalTags(id);
  return Object.fromEntries(
    Object.entries(tags).map(([key, value]) => [toLabelKey(key), value] as const),
  );
});

/** The ownership labels plus `alchemy.instance`, which tells generations of one resource apart. */
export const generationLabels = Effect.fn(function* (id: string, instanceId: string) {
  const ownership = yield* ownershipLabels(id);
  return { ...ownership, [GENERATION_LABEL]: instanceId };
});

/** Whether labels carry this resource's ownership labels. */
export const hasOwnershipLabels = Effect.fn(function* (id: string, labels: Labels) {
  const expected = yield* ownershipLabels(id);
  return Object.entries(expected).every(([key, value]) => labels?.[key] === value);
});

/** Whether labels were set by any Alchemy stack (for nuke). */
export const hasAnyAlchemyLabel = (labels: Labels) =>
  labels !== undefined && labels !== null && `${ALCHEMY_LABEL_PREFIX}stack` in labels;

/** Labels with their values set. */
export const definedLabels = (labels: Labels): Record<string, string> =>
  Object.fromEntries(
    Object.entries(labels ?? {}).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );

/** Labels without Alchemy's own. */
export const userLabels = (labels: Labels): Record<string, string> =>
  Object.fromEntries(
    Object.entries(definedLabels(labels)).filter(([key]) => !key.startsWith(ALCHEMY_LABEL_PREFIX)),
  );

/** A `labelSelector` matching every label given. */
export const labelSelector = (labels: Readonly<Record<string, string>>) =>
  Object.entries(labels)
    .map(([key, value]) => `${key}=${value}`)
    .join(",");
