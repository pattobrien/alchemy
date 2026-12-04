import { sandboxOf, Sandboxes } from "@alchemy.run/ai/Sandbox";
import { DevboxBlueprint } from "@alchemy.run/namespacelabs/DevboxBlueprint";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as Layer from "effect/Layer";

export const IDLE_TIMEOUT_SECONDS = 1500;
const BLUEPRINT_IDLE_SECONDS = 600;

const nameFor = (prefix: string, stage: string) =>
  `${prefix}-${stage}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .slice(0, 63)
    .replace(/-+$/, "");

export const LinuxBase = Effect.gen(function* () {
  return yield* DevboxBlueprint("AISandboxesLinuxBase", {
    name: nameFor("alchemy-ai-sbx", yield* Stage),
    instance: {
      shape: { virtualCpu: 2, memoryMegabytes: 4096, machineArch: "amd64", os: "linux" },
      linux: { imageName: "builtin:default" },
    },
    volumeSizeGb: 10,
    accessMode: "USER_PRIVATE",
    busyEnsureMinimumDuration: `${BLUEPRINT_IDLE_SECONDS}s`,
  });
});

export const MacBase = Effect.gen(function* () {
  return yield* DevboxBlueprint("AISandboxesMacBase", {
    name: nameFor("alchemy-ai-mac", yield* Stage),
    instance: {
      shape: {
        virtualCpu: 6,
        memoryMegabytes: 14336,
        machineArch: "arm64",
        os: "macos",
        selectors: [
          { name: "macos.version", value: "27.x" },
          { name: "macos.purpose", value: "githubrunner" },
        ],
      },
    },
    volumeSizeGb: 150,
    accessMode: "TENANT_WIDE",
    type: "TYPE_GENERAL",
    persistenceMode: "PERSISTENCE_MODE_WORKSPACE",
  });
});

const countingFetch = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const original = globalThis.fetch;
      const hosts: string[] = [];
      globalThis.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        hosts.push(new URL(url).host);
        return original(input, init);
      }, original);
      return { original, hosts };
    }),
    ({ hosts }) => Effect.map(effect, (value) => ({ value, hosts })),
    ({ original }) =>
      Effect.sync(() => {
        globalThis.fetch = original;
      }),
  );

/** `/<action>/<key>`: each action is what a harness does for one tool call or sandbox verb. */
export const sandboxRoutes = Effect.gen(function* () {
  const sandboxes = yield* Sandboxes;
  const toolCall = Effect.fn(function* (key: string) {
    return sandboxOf(yield* sandboxes.open(key));
  });

  return {
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest;
      const url = new URL(request.url, "http://worker");
      const [, action, key] = url.pathname.split("/");
      const param = (name: string) => url.searchParams.get(name) ?? "";
      if (key === undefined) return HttpServerResponse.text("not found", { status: 404 });
      switch (action) {
        case "exec":
          return yield* HttpServerResponse.json(
            yield* (yield* toolCall(key)).exec(["/bin/sh", "-c", param("cmd")]),
          );
        case "write":
          yield* (yield* toolCall(key)).writeFile(param("path"), param("text"));
          return yield* HttpServerResponse.json({ ok: true });
        case "read":
          return yield* HttpServerResponse.json({
            text: yield* (yield* toolCall(key)).readTextFile(param("path")),
          });
        case "open-twice": {
          const both = yield* Effect.all([toolCall(key), toolCall(key)], { concurrency: 2 });
          const results = yield* Effect.forEach(both, (sandbox) => sandbox.exec("echo ok"), {
            concurrency: 2,
          });
          return yield* HttpServerResponse.json(results);
        }
        case "warm": {
          const calls = Number(param("n"));
          yield* (yield* toolCall(key)).exec("true");
          const { value, hosts } = yield* countingFetch(
            Effect.forEach(
              Array.from({ length: calls }),
              () => Effect.flatMap(toolCall(key), (sandbox) => sandbox.exec("true")),
              { concurrency: 1 },
            ),
          );
          return yield* HttpServerResponse.json({
            exitCodes: value.map((result) => result.exitCode),
            devboxApi: hosts.filter(
              (host) =>
                host.endsWith("namespaceapis.com") && !host.endsWith(".compute.namespaceapis.com"),
            ),
            commands: hosts.filter((host) => host.endsWith(".compute.namespaceapis.com")),
          });
        }
        case "suspend":
          yield* sandboxes.suspend(key);
          return yield* HttpServerResponse.json({ ok: true });
        case "remove":
          yield* sandboxes.remove(key);
          return yield* HttpServerResponse.json({ ok: true });
        default:
          return HttpServerResponse.text("not found", { status: 404 });
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
      ),
    ),
  };
});

export const sandboxWorker = <E, R>(layer: Layer.Layer<Sandboxes, E, R>) =>
  sandboxRoutes.pipe(Effect.provide(layer));
