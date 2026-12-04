import * as Limrun from "@alchemy.run/limrun";
import * as Effect from "effect/Effect";
import { app, WorkerGateway } from "../conformance/app.ts";

/** The conformance program in a Limrun macOS sandbox. */
export default class GatewayedLimrun extends Limrun.Sandbox<GatewayedLimrun>()(
  "GatewayedLimrun",
  { main: import.meta.url, inactivityTimeout: "3 minutes", hardTimeout: "10 minutes" },
  app.pipe(Effect.provide(WorkerGateway)),
) {}
