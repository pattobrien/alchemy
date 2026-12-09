import { describe, expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { safeHttpEffect } from "alchemy/Http";
import { makeFetchRpcStub } from "alchemy/Rpc";
import { createHostRuntimeContext } from "alchemy/Runtime/Process";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { serveSandboxAgent } from "alchemy/SandboxAgent";
import { makeSandboxAgentClient, type SandboxAgentRpc } from "alchemy/SandboxAgentClient";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const token = "test-token";

const connectAgent = Effect.gen(function* () {
  const handler = yield* serveSandboxAgent(
    { token },
    {},
    Effect.succeed(HttpServerResponse.text("Not Found", { status: 404 })),
  );
  const webHandler = HttpEffect.toWebHandler(safeHttpEffect(handler));
  return makeSandboxAgentClient(
    makeFetchRpcStub<SandboxAgentRpc>({
      baseUrl: "http://sandbox",
      fetch: (request) =>
        Effect.gen(function* () {
          const web = yield* HttpClientRequest.toWeb(HttpClientRequest.bearerToken(request, token));
          const response = yield* Effect.promise(() => webHandler(web));
          return HttpClientResponse.fromWeb(request, response);
        }),
    }),
  );
});

const inRuntime = Effect.provideService(
  RuntimeContext,
  createHostRuntimeContext("Test.Host")("SandboxAgent"),
);

describe("SandboxAgent processes", { tags: ["local"] }, () => {
  layer(NodeServices.layer, { excludeTestServices: true })((it) => {
    it.effect(
      "wait returns 128 + the signal number after a process is killed by a signal",
      () =>
        Effect.gen(function* () {
          const sandbox = yield* connectAgent;
          const process = yield* sandbox.start(["sleep", "60"]);
          yield* process.kill("SIGTERM");
          expect(yield* process.wait).toEqual({ exitCode: 143 });
        }).pipe(inRuntime),
      { exclusive: true },
    );

    it.effect(
      "exec returns 128 + the signal number when the command is killed by a signal",
      () =>
        Effect.gen(function* () {
          const sandbox = yield* connectAgent;
          const result = yield* sandbox.exec("kill -TERM $$");
          expect(result.exitCode).toBe(143);
        }).pipe(inRuntime),
      { exclusive: true },
    );
  });
});
