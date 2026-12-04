import * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import * as Namespace from "alchemy/Namespace";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { CreateDevbox, type CreateDevboxClient } from "./CreateDevbox.ts";
import { DevboxNotReturned } from "./Devbox.ts";
import type { DevboxBlueprint } from "./DevboxBlueprint.ts";
import {
  DevboxLabelReserved,
  DevboxNotOwned,
  DevboxStartTimedOut,
  type CreateDevboxInput,
  type DevboxSummary,
  type NamespaceDevbox,
} from "./DevboxClient.ts";
import {
  authorizeWith,
  bindingKey,
  bindValue,
  labelsOf,
  makeHostBinder,
  readValue,
  RESTRICTED_WORKLOAD_TOKEN,
  toLabelList,
} from "./internal/DevboxAccess.ts";
import { dropConnection, makeHandle, makeSession } from "./internal/DevboxHandle.ts";
import { DevboxBindingOwner, labelFilter, ownerLabelsOf } from "./internal/DevboxOwner.ts";
import { reservedLabelKeys } from "./Labels.ts";

const seconds = (input: Duration.Input) =>
  `${Math.ceil(Duration.toSeconds(Duration.fromInputUnsafe(input)))}s`;

const byKey = ([a]: [string, string], [b]: [string, string]) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * {@link CreateDevbox} over Namespace's API; works on any host.
 *
 * @layer
 * @provides NamespaceLabs.CreateDevbox
 * @product Devbox
 */
export const CreateDevboxHttp = Layer.effect(
  CreateDevbox,
  Effect.gen(function* () {
    const Owner = yield* DevboxBindingOwner;
    const bindHost = yield* makeHostBinder;
    return Effect.fn(function* (blueprint: DevboxBlueprint) {
      const purpose = `CREATE_${blueprint.LogicalId}`;
      const binding = `NamespaceLabs.CreateDevbox(${blueprint.LogicalId})`;
      const key = (name: string) => bindingKey(purpose, name);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const host = yield* bindHost({
          binding,
          controlKey: key("TOKEN"),
          controlTokenId: `CreateDevbox${blueprint.LogicalId}Token`,
          grants: [
            {
              resourceType: "devbox",
              resourceId: "*",
              actions: ["activate", "create", "expire", "fetch", "list", "update"],
            },
            { resourceType: "instance", resourceId: "*", actions: ["exec", "get"] },
            { resourceType: "instance/ingress", resourceId: "*", actions: ["register", "list"] },
            { resourceType: "volume/persistent", resourceId: "*", actions: ["describe", "list"] },
          ],
        });
        yield* blueprint.bind`NamespaceLabs.CreateDevbox(${host})`({
          workloadToken: RESTRICTED_WORKLOAD_TOKEN,
        });
        const owner = yield* Namespace.push(
          host.LogicalId,
          Owner(`CreateDevbox${blueprint.LogicalId}Owner`, {
            host: host.LogicalId,
            binding: blueprint.LogicalId,
            blueprintId: blueprint.id,
          }),
        );
        yield* bindValue(key("BLUEPRINT_ID"), blueprint.id);
        yield* bindValue(key("OWNER_STACK"), owner.stack);
        yield* bindValue(key("OWNER_STAGE"), owner.stage);
        yield* bindValue(key("OWNER_HOST"), owner.host);
        yield* bindValue(key("OWNER_BINDING"), owner.binding);
      }

      const authorize = authorizeWith(key("TOKEN"));
      const session = yield* makeSession(authorize);

      const ownerLabels = Effect.map(
        Effect.all({
          stack: readValue(key("OWNER_STACK")),
          stage: readValue(key("OWNER_STAGE")),
          host: readValue(key("OWNER_HOST")),
          binding: readValue(key("OWNER_BINDING")),
        }),
        ownerLabelsOf,
      );

      const labelsFor = Effect.fn(function* (user: Record<string, string> | undefined) {
        const reserved = reservedLabelKeys(user);
        if (reserved.length > 0) return yield* new DevboxLabelReserved({ keys: reserved });
        return { ...user, ...(yield* ownerLabels) };
      });

      const owns = Effect.fn(function* (devbox: privateDevbox.DevBox) {
        const labels = labelsOf(devbox.labels);
        const owner = yield* ownerLabels;
        return Object.entries(owner).every(([name, value]) => labels[name] === value);
      });

      const start = (name: string, input: CreateDevboxInput) =>
        Effect.gen(function* () {
          if (input.idleTimeout !== undefined) {
            yield* authorize(
              privateDevbox.update({ name, busyEnsureMinimumDuration: seconds(input.idleTimeout) }),
            );
          }
          const activate = authorize(privateDevbox.activate({ name, waitForReadiness: true }));
          const startTimeout = input.startTimeout;
          yield* startTimeout === undefined
            ? activate
            : activate.pipe(
                Effect.timeoutOrElse({
                  duration: startTimeout,
                  orElse: () =>
                    Effect.fail(
                      new DevboxStartTimedOut({
                        devbox: name,
                        timeout: Duration.format(Duration.fromInputUnsafe(startTimeout)),
                      }),
                    ),
                }),
              );
        });

      const created = <E, R>(
        name: string,
        input: CreateDevboxInput,
        make: Effect.Effect<{ readonly devbox?: privateDevbox.DevBox | undefined }, E, R>,
      ) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const response = yield* make;
            return yield* restore(
              Effect.gen(function* () {
                const devbox = response.devbox;
                if (devbox === undefined) return yield* new DevboxNotReturned({ devbox: name });
                yield* start(name, input);
                return handleOf(devbox);
              }),
            ).pipe(
              Effect.onExit((exit) =>
                Exit.isFailure(exit)
                  ? privateDevbox.expire({ name }).pipe(authorize, Effect.ignore)
                  : Effect.void,
              ),
            );
          }),
        );

      const handleOf = (devbox: privateDevbox.DevBox): NamespaceDevbox => ({
        ...makeHandle(session, Effect.succeed(devbox.name)),
        devboxId: devbox.id,
        name: devbox.name,
        expire: () =>
          Effect.gen(function* () {
            yield* dropConnection(session, devbox.name);
            yield* authorize(privateDevbox.expire({ name: devbox.name }));
          }),
        fork: (input) =>
          Effect.gen(function* () {
            const labels = yield* labelsFor(input.labels);
            return yield* created(
              input.name,
              input,
              authorize(
                privateDevbox.createFromDevbox({
                  name: input.name,
                  fromDevbox: devbox.name,
                  labels: toLabelList(labels),
                }),
              ),
            );
          }),
      });

      const toSummary = (devbox: privateDevbox.DevBox): DevboxSummary => ({
        devboxId: devbox.id,
        name: devbox.name,
        os: devbox.instanceShape?.os,
        labels: labelsOf(devbox.labels),
        createdAt: devbox.createdAt,
      });

      const fetchOwned = Effect.fn(function* (name: string) {
        const devbox = yield* authorize(privateDevbox.fetch({ name })).pipe(
          Effect.map((response) => response.devbox),
          Effect.catchTag("DevboxNotFound", () => Effect.undefined),
        );
        if (devbox === undefined || devbox.destroyedAt !== undefined) return undefined;
        if (!(yield* owns(devbox))) return yield* new DevboxNotOwned({ devbox: name });
        return devbox;
      });

      const ownerId = Effect.flatMap(ownerLabels, (labels) =>
        Effect.map(
          Effect.promise(() =>
            crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(JSON.stringify(Object.entries(labels).sort(byKey))),
            ),
          ),
          (digest) =>
            Array.from(new Uint8Array(digest).subarray(0, 6), (byte) =>
              byte.toString(16).padStart(2, "0"),
            ).join(""),
        ),
      );

      const client: CreateDevboxClient = {
        ownerId,
        create: (input) =>
          Effect.gen(function* () {
            const labels = yield* labelsFor(input.labels);
            const blueprintId = yield* readValue(key("BLUEPRINT_ID"));
            return yield* created(
              input.name,
              input,
              authorize(
                privateDevbox.createFromBlueprint({
                  name: input.name,
                  blueprintId,
                  activate: false,
                  labels: toLabelList(labels),
                }),
              ),
            );
          }),
        get: (name) =>
          Effect.map(fetchOwned(name), (devbox) =>
            devbox === undefined ? undefined : handleOf(devbox),
          ),
        list: (input) =>
          Effect.gen(function* () {
            const labels = yield* labelsFor(input?.labels);
            const devboxes = yield* privateDevbox.list
              .items({ matchLabels: labelFilter(labels) })
              .pipe(Stream.runCollect, authorize);
            return Array.from(devboxes)
              .filter((devbox) => devbox.destroyedAt === undefined)
              .map(toSummary);
          }),
        expire: (name) =>
          Effect.gen(function* () {
            const devbox = yield* fetchOwned(name);
            if (devbox === undefined) return;
            yield* dropConnection(session, name);
            yield* authorize(privateDevbox.expire({ name }));
          }),
      };
      return client;
    });
  }),
);
