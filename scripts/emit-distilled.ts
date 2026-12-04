import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { emitDistilled, emittedDistilled } from "./distilled.ts";

Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  yield* emitDistilled(root, yield* emittedDistilled(root));
}).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
