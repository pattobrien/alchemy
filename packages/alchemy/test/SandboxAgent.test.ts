import { describe, expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { safeHttpEffect } from "@/Http";
import { makeFetchRpcStub } from "@/Rpc";
import { createHostRuntimeContext } from "@/Runtime/Process";
import { RuntimeContext } from "@/RuntimeContext";
import {
  bearerToken,
  serveSandboxAgent,
  type SandboxAgentAuthorizer,
  type SandboxAgentCall,
} from "@/SandboxAgent";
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
    it.effect("the authorizer is asked about each call, with its header and method", () =>
      Effect.gen(function* () {
        const calls: Array<SandboxAgentCall> = [];
        const sandbox = yield* connectAgentWith((call) =>
          Effect.sync(() => {
            calls.push(call);
            return true;
          }),
        );
        expect((yield* sandbox.exec("echo admitted")).stdout).toBe("admitted\n");
        expect(calls).toEqual([{ authorization: `Bearer ${token}`, method: "sandbox.exec" }]);
      }).pipe(inRuntime),
    );

    it.effect("a call fails when the agent's authorizer refuses it", () =>
      Effect.gen(function* () {
        const sandbox = yield* connectAgentWith(() => Effect.succeed(false));
        const refused = yield* Effect.flip(sandbox.exec("echo refused"));
        expect(refused.message).toContain("401");
      }).pipe(inRuntime),
    );

    it.effect("bearerToken admits its own token and nothing else", () =>
      Effect.gen(function* () {
        const authorize = bearerToken(token);
        const admits = (authorization: string | undefined) =>
          authorize({ authorization, method: "sandbox.exec" });
        expect(yield* admits(`Bearer ${token}`)).toBe(true);
        expect(yield* admits("Bearer test-tokem")).toBe(false);
        expect(yield* admits("Bearer test-token-and-more")).toBe(false);
        expect(yield* admits("Bearer test")).toBe(false);
        expect(yield* admits(`bearer ${token}`)).toBe(false);
        expect(yield* admits(` Bearer ${token}`)).toBe(false);
        expect(yield* admits(token)).toBe(false);
        expect(yield* admits("")).toBe(false);
        expect(yield* admits(undefined)).toBe(false);
      }),
    );
  });
});

const idleSamples = Effect.fn(function* (authorize: SandboxAgentAuthorizer) {
  const samples: Array<number> = [];
  const sandbox = yield* connectAgentWith(authorize, (idleMillis) =>
    Effect.sync(() => {
      samples.push(idleMillis);
    }),
  );
  const next = Effect.sync(() => samples.length).pipe(
    Effect.flatMap((seen) =>
      Effect.sync(() => samples.slice(seen)).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("200 millis"),
          until: (fresh) => fresh.length > 0,
          times: 100,
        }),
      ),
    ),
    Effect.map((fresh) => fresh[0]),
  );
  const until = (holds: (idleMillis: number | undefined) => boolean) =>
    next.pipe(Effect.repeat({ until: holds, times: 15 }));
  return { sandbox, next, until };
});

describe("SandboxAgent idleness", { tags: ["local"] }, () => {
  layer(NodeServices.layer, { excludeTestServices: true })((it) => {
    it.effect(
      "onIdle reports 0 while a call is in flight, and a growing time after it ends",
      () =>
        Effect.gen(function* () {
          const { sandbox, next, until } = yield* idleSamples(bearerToken(token));
          const running = yield* Effect.forkChild(sandbox.exec("sleep 8"));
          yield* Effect.sleep("1 second");
          expect(yield* next).toBe(0);
          expect(yield* next).toBe(0);
          yield* Fiber.join(running);
          expect(yield* until((idle) => idle !== undefined && idle >= 2000)).toBeGreaterThanOrEqual(
            2000,
          );
        }).pipe(inRuntime),
      { timeout: 60_000 },
    );

    it.effect(
      "a refused call does not count as use",
      () =>
        Effect.gen(function* () {
          const { sandbox, until } = yield* idleSamples(() => Effect.succeed(false));
          yield* until((idle) => idle !== undefined && idle >= 2000);
          yield* Effect.flip(sandbox.exec("echo refused"));
          expect(yield* until(() => true)).toBeGreaterThanOrEqual(2000);
        }).pipe(inRuntime),
      { timeout: 60_000 },
    );

    it.effect(
      "a process left running with nobody attached does not count as use",
      () =>
        Effect.gen(function* () {
          const { sandbox, until } = yield* idleSamples(bearerToken(token));
          const process = yield* sandbox.start("sleep 30");
          expect(yield* until((idle) => idle !== undefined && idle >= 2000)).toBeGreaterThanOrEqual(
            2000,
          );
          yield* process.kill();
        }).pipe(inRuntime),
      { timeout: 60_000 },
    );

    it.effect(
      "the idle time starts over when an attached output stream ends",
      () =>
        Effect.gen(function* () {
          const { sandbox, next } = yield* idleSamples(bearerToken(token));
          const process = yield* sandbox.start("sleep 7");
          yield* Stream.runDrain(process.output);
          const after = yield* next;
          expect(after).toBeDefined();
          expect(after).toBeLessThan(5000);
        }).pipe(inRuntime),
      { timeout: 60_000 },
    );

    it.effect(
      "onIdle keeps being called after one call to it fails",
      () =>
        Effect.gen(function* () {
          let calls = 0;
          yield* connectAgentWith(bearerToken(token), () =>
            Effect.suspend(() => (++calls === 1 ? Effect.die("boom") : Effect.void)),
          );
          const seen = yield* Effect.sync(() => calls).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("500 millis"),
              until: (count) => count >= 3,
              times: 40,
            }),
          );
          expect(seen).toBeGreaterThanOrEqual(3);
        }).pipe(inRuntime),
      { timeout: 60_000 },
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
