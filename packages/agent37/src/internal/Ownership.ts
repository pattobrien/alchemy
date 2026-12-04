import { createInternalTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";

export type Metadata = Readonly<Record<string, string | null | undefined>> | null | undefined;

export const ALCHEMY_METADATA_PREFIX = "alchemy::";

export const INSTANCE_METADATA_KEY = `${ALCHEMY_METADATA_PREFIX}instance`;

export const ownershipMetadata = Effect.fn(function* (id: string, instanceId: string) {
  const tags: Record<string, string> = yield* createInternalTags(id);
  const metadata: Record<string, string> = { ...tags, [INSTANCE_METADATA_KEY]: instanceId };
  return metadata;
});

export const hasOwnershipMetadata = Effect.fn(function* (id: string, metadata: Metadata) {
  const expected: Record<string, string> = yield* createInternalTags(id);
  return Object.entries(expected).every(([key, value]) => metadata?.[key] === value);
});

export const isGeneration = (metadata: Metadata, instanceId: string) =>
  metadata?.[INSTANCE_METADATA_KEY] === instanceId;

export const isAlchemyOwned = (metadata: Metadata) =>
  typeof metadata?.[`${ALCHEMY_METADATA_PREFIX}stack`] === "string";

export const stringMetadata = (metadata: Metadata): Record<string, string> =>
  Object.fromEntries(
    Object.entries(metadata ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

export const userMetadata = (metadata: Metadata): Record<string, string> =>
  Object.fromEntries(
    Object.entries(stringMetadata(metadata)).filter(
      ([key]) => !key.startsWith(ALCHEMY_METADATA_PREFIX),
    ),
  );

export const reservedMetadataKeys = (metadata: Readonly<Record<string, string>> | undefined) =>
  Object.keys(metadata ?? {}).filter((key) => key.startsWith(ALCHEMY_METADATA_PREFIX));
