import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { generateApiReference, sourceRoots } from "../../scripts/generate-api-reference.ts";
import { writeReference } from "../plugins/reference-files.ts";

const reference = await Effect.runPromise(
  generateApiReference(sourceRoots).pipe(Effect.provide(NodeServices.layer)),
);
await writeReference(reference);
console.log(
  `${reference.pages.length} pages from ${reference.resources} resources, ${reference.skipped} files skipped`,
);
