import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ConnectDevbox } from "./ConnectDevbox.ts";
import type { Devbox } from "./Devbox.ts";
import type { ConnectedDevbox } from "./DevboxClient.ts";
import {
  authorizeWith,
  bindingKey,
  bindValue,
  makeHostBinder,
  readValue,
  RESTRICTED_WORKLOAD_TOKEN,
} from "./internal/DevboxAccess.ts";
import { makeHandle, makeSession } from "./internal/DevboxHandle.ts";

/**
 * {@link ConnectDevbox} over Namespace's API; works on any host.
 *
 * @layer
 * @provides NamespaceLabs.ConnectDevbox
 * @product Devbox
 */
export const ConnectDevboxHttp = Layer.effect(
  ConnectDevbox,
  Effect.gen(function* () {
    const bindHost = yield* makeHostBinder;
    return Effect.fn(function* (devbox: Devbox) {
      const purpose = `CONNECT_${devbox.LogicalId}`;
      const binding = `NamespaceLabs.ConnectDevbox(${devbox.LogicalId})`;
      const key = (name: string) => bindingKey(purpose, name);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const blueprint = devbox.Props.blueprint;
        const host = yield* bindHost({
          binding,
          controlKey: key("TOKEN"),
          controlTokenId: `ConnectDevbox${devbox.LogicalId}Token`,
          grants: [
            {
              resourceType: "devbox",
              resourceId: devbox.name,
              actions: ["activate", "create", "fetch", "list", "update"],
            },
            { resourceType: "instance", resourceId: "*", actions: ["exec", "get"] },
            { resourceType: "instance/ingress", resourceId: "*", actions: ["register", "list"] },
          ],
        });
        if (blueprint !== undefined && typeof blueprint !== "string") {
          yield* blueprint.bind`NamespaceLabs.ConnectDevbox(${host}, ${devbox})`({
            workloadToken: RESTRICTED_WORKLOAD_TOKEN,
          });
        }
        yield* devbox.bind`NamespaceLabs.ConnectDevbox(${host})`({
          workloadToken: RESTRICTED_WORKLOAD_TOKEN,
        });
        yield* bindValue(key("NAME"), devbox.name);
        yield* bindValue(key("ID"), devbox.id);
      }
      const session = yield* makeSession(authorizeWith(key("TOKEN")));
      const name = readValue(key("NAME"));
      return {
        ...makeHandle(session, name),
        devboxId: readValue(key("ID")),
        name,
      } satisfies ConnectedDevbox;
    });
  }),
);
