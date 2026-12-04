import * as Cloudflare from "@alchemy.run/cloudflare";
import { ConnectDevbox } from "@alchemy.run/namespacelabs/ConnectDevbox";
import { ConnectDevboxHttp } from "@alchemy.run/namespacelabs/ConnectDevboxHttp";
import { CreateDevbox } from "@alchemy.run/namespacelabs/CreateDevbox";
import { CreateDevboxHttp } from "@alchemy.run/namespacelabs/CreateDevboxHttp";
import { Devbox } from "@alchemy.run/namespacelabs/Devbox";
import { DevboxBlueprint } from "@alchemy.run/namespacelabs/DevboxBlueprint";
import {
  authorizeWith,
  bindingKey,
  readSecret,
} from "@alchemy.run/namespacelabs/internal/DevboxAccess";
import * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

export const namesFor = (stage: string) => {
  const base = `alchemy-bind-${stage}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .slice(0, 40)
    .replace(/-+$/, "");
  return {
    blueprint: base,
    connected: `${base}-conn`,
    created: `${base}-box`,
    fork: `${base}-fork`,
    timedOut: `${base}-late`,
    interrupted: `${base}-cut`,
    secondBlueprint: `${base}-two`,
    connectBlueprint: `${base}-cbp`,
    fromBlueprint: `${base}-from`,
  };
};

export const ECHO_PORT = 8080;

export const ECHO_SERVER = [
  "import http.server, json",
  "class Echo(http.server.BaseHTTPRequestHandler):",
  "    def do_GET(self):",
  "        body = json.dumps({k.lower(): v for k, v in self.headers.items()}).encode()",
  "        self.send_response(200)",
  "        self.send_header('content-type', 'application/json')",
  "        self.end_headers()",
  "        self.wfile.write(body)",
  `http.server.HTTPServer(("0.0.0.0", ${ECHO_PORT}), Echo).serve_forever()`,
].join("\n");

export const sha256 = (text: string) =>
  Effect.map(
    Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
    (digest) => Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(""),
  );

interface Call {
  readonly host: string;
  readonly path: string;
}

/**
 * Runs `effect` and counts its HTTP calls: `commandCalls` run a command on a
 * devbox, `devboxApiCalls` reach any other Namespace API.
 */
export const counted = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const calls: Call[] = [];
    const fetch: typeof globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input.toString());
        calls.push({ host: url.host, path: url.pathname });
        return globalThis.fetch(input, init);
      },
      { preconnect: globalThis.fetch.preconnect },
    );
    const value = yield* effect.pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    const isCommand = (call: Call) =>
      call.path.endsWith("/RunCommandSync") || call.path.endsWith("/RunCommand");
    return {
      value,
      commandCalls: calls.filter(isCommand).length,
      devboxApiCalls: calls.filter(
        (call) => call.host.endsWith("namespaceapis.com") && !isCommand(call),
      ).length,
      calls,
    };
  });

const linuxShape = {
  virtualCpu: 2,
  memoryMegabytes: 4096,
  machineArch: "amd64",
  os: "linux",
} as const;

export const flipTag = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.match(effect, { onFailure: (error) => error._tag, onSuccess: () => "succeeded" });

export const serve = <R>(routes: (path: string) => Effect.Effect<unknown, unknown, R>) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const path = new URL(request.url, "http://worker").pathname;
    return yield* routes(path).pipe(
      Effect.flatMap((body) => HttpServerResponse.json(body)),
      Effect.catchCause((cause) =>
        HttpServerResponse.json({ error: Cause.pretty(cause) }, { status: 500 }),
      ),
    );
  });

export const ConnectedBox = Effect.gen(function* () {
  return yield* Devbox("BindingsDevbox", {
    name: namesFor(yield* Stage).connected,
    imageName: "builtin:default",
    shape: linuxShape,
    volumeSizeGb: 10,
    busyEnsureMinimumDuration: "900s",
  });
});

export const SecondBlueprint = Effect.gen(function* () {
  return yield* DevboxBlueprint("SecondBlueprint", {
    name: namesFor(yield* Stage).secondBlueprint,
    instance: { shape: linuxShape, linux: { imageName: "builtin:default" } },
    volumeSizeGb: 10,
    accessMode: "USER_PRIVATE",
    busyEnsureMinimumDuration: "900s",
  });
});

export const BindingsBlueprint = Effect.gen(function* () {
  return yield* DevboxBlueprint("BindingsBlueprint", {
    name: namesFor(yield* Stage).blueprint,
    instance: { shape: linuxShape, linux: { imageName: "builtin:default" } },
    volumeSizeGb: 10,
    accessMode: "USER_PRIVATE",
    busyEnsureMinimumDuration: "900s",
  });
});

export const ConnectBlueprint = Effect.gen(function* () {
  return yield* DevboxBlueprint("ConnectBlueprint", {
    name: namesFor(yield* Stage).connectBlueprint,
    instance: { shape: linuxShape, linux: { imageName: "builtin:default" } },
    volumeSizeGb: 10,
    accessMode: "USER_PRIVATE",
    busyEnsureMinimumDuration: "900s",
  });
});

export const FromBlueprintBox = Effect.gen(function* () {
  return yield* Devbox("FromBlueprintDevbox", {
    name: namesFor(yield* Stage).fromBlueprint,
    blueprint: yield* ConnectBlueprint,
  });
});
