import * as Agent37 from "@alchemy.run/agent37";
import * as Effect from "effect/Effect";
import { app, WorkerGateway } from "../conformance/app.ts";

/** The conformance program in an Agent37 sandbox, on its public port. */
export default class GatewayedAgent37 extends Agent37.Sandbox<GatewayedAgent37>()(
  "GatewayedAgent37",
  { main: import.meta.url, public: true },
  app.pipe(Effect.provide(WorkerGateway)),
) {}
