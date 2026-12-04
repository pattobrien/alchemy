import { describe, expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { safeHttpEffect } from "@/Http";
import { makeFetchRpcStub } from "@/Rpc";
import { createHostRuntimeContext } from "@/Runtime/Process";
import { RuntimeContext } from "@/RuntimeContext";
import { bearerToken, serveSandboxAgent, type SandboxAgentAuthorizer } from "@/SandboxAgent";
import { makeSandboxAgentClient, type SandboxAgentRpc } from "@/SandboxAgentClient";

const token = "test-token";

const connectAgentWith = Effect.fn(function* (
  authorize: SandboxAgentAuthorizer,
  onIdle?: (idleMillis: number) => Effect.Effect<void>,
) {
  const handler = yield* serveSandboxAgent(
    { authorize, onIdle },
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

const connectAgent = connectAgentWith(bearerToken(token));

const inRuntime = Effect.provideService(
  RuntimeContext,
  createHostRuntimeContext("Test.Host")("SandboxAgent"),
);

describe("SandboxAgent authorization", { tags: ["local"] }, () => {
  layer(NodeServices.layer, { excludeTestServices: true })((it) => {
    it.effect("a call runs when the agent's authorizer admits its Authorization header", () =>
      Effect.gen(function* () {
        const sandbox = yield* connectAgentWith((header) =>
          Effect.succeed(header === `Bearer ${token}`),
        );
        expect((yield* sandbox.exec("echo admitted")).stdout).toBe("admitted\n");
      }).pipe(inRuntime),
    );

    it.effect("a call fails when the agent's authorizer refuses it", () =>
      Effect.gen(function* () {
        const sandbox = yield* connectAgentWith(() => Effect.succeed(false));
        const refused = yield* Effect.flip(sandbox.exec("echo refused"));
        expect(refused.message).toContain("401");
      }).pipe(inRuntime),
    );

    it.effect("bearerToken refuses a different token of the same length", () =>
      Effect.gen(function* () {
        const authorize = bearerToken(token);
        expect(yield* authorize(`Bearer ${token}`)).toBe(true);
        expect(yield* authorize("Bearer test-tokem")).toBe(false);
        expect(yield* authorize(undefined)).toBe(false);
      }),
    );
  });
});

describe("SandboxAgent idleness", { tags: ["local"] }, () => {
  layer(NodeServices.layer, { excludeTestServices: true })((it) => {
    it.effect(
      "onIdle reports 0 while a command runs and a growing time after it ends",
      () =>
        Effect.gen(function* () {
          const samples: Array<number> = [];
          const sandbox = yield* connectAgentWith(bearerToken(token), (idleMillis) =>
            Effect.sync(() => {
              samples.push(idleMillis);
            }),
          );
          yield* sandbox.exec("sleep 5");
          const during = samples.length;
          yield* Effect.sleep("5 seconds");
          expect(samples.slice(1, during)).toEqual(samples.slice(1, during).map(() => 0));
          expect(during).toBeGreaterThanOrEqual(3);
          const after = samples.slice(during + 1);
          expect(Math.max(0, ...after)).toBeGreaterThanOrEqual(2000);
        }).pipe(inRuntime),
      { timeout: 30_000 },
    );
  });
});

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
