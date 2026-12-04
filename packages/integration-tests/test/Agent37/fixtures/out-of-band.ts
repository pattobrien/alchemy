import * as Agent37 from "@alchemy.run/agent37";
import { fromAuthProvider } from "@alchemy.run/agent37/Credentials";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";

/** Calls from the test process, with the credentials the stack deploys with. */
export const outOfBand = Effect.provide(
  Layer.mergeAll(
    fromAuthProvider().pipe(Layer.provide(Agent37.Agent37Auth)),
    FetchHttpClient.layer,
  ),
);
