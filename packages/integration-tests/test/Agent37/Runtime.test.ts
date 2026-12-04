import * as Agent37 from "@alchemy.run/agent37";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sandbox from "@distilled.cloud/agent37/sandbox";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { asyncSandbox } from "./fixtures/async-sandbox.ts";
import EffectSandboxV2 from "./fixtures/effect-sandbox-v2.ts";
import EffectSandbox from "./fixtures/effect-sandbox.ts";

const { test } = Test.make({ providers: Agent37.providers(), state: Alchemy.localState() });

const INSTANCES = "agent37:instances";

const Served = Schema.Struct({
  form: Schema.String,
  greeting: Schema.String,
  revision: Schema.String,
});

const required = <A>(value: A | undefined, what: string) =>
  value === undefined ? Effect.die(new Error(`${what} is missing`)) : Effect.succeed(value);

const status = (url: string, headers: Record<string, string> = {}) =>
  HttpClient.execute(HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers))).pipe(
    Effect.timeout("20 seconds"),
    Effect.map((response) => response.status),
  );

const serve = (url: string, revision: string, headers: Record<string, string> = {}) =>
  HttpClient.execute(HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers))).pipe(
    Effect.timeout("20 seconds"),
    Effect.flatMap((response) =>
      response.status === 200
        ? HttpClientResponse.schemaBodyJson(Served)(response)
        : Effect.flatMap(response.text, (text) =>
            Effect.fail(new Error(`${response.status}: ${text}`)),
          ),
    ),
    Effect.filterOrFail(
      (body) => body.revision === revision,
      (body) => new Error(`served revision ${body.revision}, expected ${revision}`),
    ),
  );

const publicPortsOf = (id: string) =>
  sandbox
    .listInstancePublicPorts({ id })
    .pipe(
      Effect.map(({ data }) =>
        data.map((entry) => ({ port: entry.port, prefix: entry.prefix, label: entry.label })),
      ),
    );

const workspaceKey = Effect.map(Config.Redacted("AGENT37_API_KEY"), (key) => ({
  "X-Agent37-Key": Redacted.value(key),
}));

const instanceGone = (id: string) =>
  sandbox.getInstance({ id }).pipe(
    Effect.map((instance) => instance.status === "deleted"),
    Effect.catchTag("ResourceNotFound", () => Effect.succeed(true)),
    Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until: (gone) => gone, times: 15 }),
  );

const templateGone = (name: string) =>
  sandbox.getTemplate({ name }).pipe(
    Effect.map(() => false),
    Effect.catchTag("ResourceNotFound", () => Effect.succeed(true)),
    Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until: (gone) => gone, times: 10 }),
  );

const allNoop = (plan: { resources: Record<string, { action: string }> }) =>
  Object.values(plan.resources).every((node) => node.action === "noop");

describe(
  "Agent37.Sandbox runtime",
  { tags: ["live", "provider:agent37", "provider:agent37:sandbox"] },
  () => {
    test.provider(
      "runs an Effect program on a public port, moves it to new code in place, and deletes its template",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const v1Program = Effect.gen(function* () {
            return { box: yield* EffectSandbox };
          });
          const v2Program = Effect.gen(function* () {
            return { box: yield* EffectSandboxV2 };
          });

          const { box: v1 } = yield* stack.deploy(v1Program);
          const template = yield* required(v1.program?.template, "the program's template");
          expect(v1.program?.port).toBe(3000);
          expect(v1.program?.public).toBe(true);
          expect(v1.url).toBe(`https://p3000-${v1.sandboxId}.agent37.app`);
          expect(yield* serve(v1.url, "v1")).toEqual({
            form: "effect",
            greeting: "hello-from-effect",
            revision: "v1",
          });
          const builtV1 = yield* sandbox.getTemplate({ name: template });
          expect(builtV1.default_port).toBe(3000);
          expect(builtV1.description).toBe(`alchemy-program:${v1.program?.hash}`);
          expect(
            (yield* sandbox.getInstance({ id: v1.sandboxId })).metadata?.["alchemy::template"],
          ).toBe(template);
          expect(builtV1.entrypoint).toEqual(v1.program?.command);
          expect((yield* sandbox.getInstance({ id: v1.sandboxId })).template).toBe(template);

          const { box: v2 } = yield* stack.deploy(v2Program);
          expect(v2.sandboxId).toBe(v1.sandboxId);
          expect(v2.program?.template).toBe(template);
          expect(v2.url).toBe(v1.url);
          expect((yield* serve(v2.url, "v2")).revision).toBe("v2");
          const builtV2 = yield* sandbox.getTemplate({ name: template });
          expect(builtV2.revision).toBe((builtV1.revision ?? 0) + 1);
          expect(builtV2.entrypoint).toEqual(v1.program?.command);
          expect(builtV2.description).toBe(`alchemy-program:${v2.program?.hash}`);
          expect((yield* sandbox.getInstance({ id: v1.sandboxId })).template_revision).toBe(
            builtV2.revision,
          );

          expect(allNoop(yield* stack.plan(v2Program))).toBe(true);

          yield* stack.destroy();
          expect(yield* instanceGone(v1.sandboxId)).toBe(true);
          expect(yield* templateGone(template)).toBe(true);
        }),
      { timeout: 240_000, exclusive: INSTANCES },
    );

    test.provider(
      "runs an async program behind the workspace key, moves it to new code in place, and deletes its template",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const key = yield* workspaceKey;

          const { box: v1 } = yield* stack.deploy(
            Effect.gen(function* () {
              return { box: yield* asyncSandbox("v1") };
            }),
          );
          const template = yield* required(v1.program?.template, "the program's template");
          expect(v1.program?.public).toBe(false);
          expect(v1.url).toBe(`https://${v1.sandboxId}-3000.agent37.app`);
          expect(yield* serve(v1.url, "v1", key)).toEqual({
            form: "async",
            greeting: "hello-from-async",
            revision: "v1",
          });
          expect(yield* status(v1.url)).not.toBe(200);

          const { box: v2 } = yield* stack.deploy(
            Effect.gen(function* () {
              return { box: yield* asyncSandbox("v2") };
            }),
          );
          expect(v2.sandboxId).toBe(v1.sandboxId);
          expect(v2.program?.template).toBe(template);
          expect((yield* serve(v2.url, "v2", key)).revision).toBe("v2");

          const { box: opened } = yield* stack.deploy(
            Effect.gen(function* () {
              return { box: yield* asyncSandbox("v2", { public: true }) };
            }),
          );
          expect(opened.sandboxId).toBe(v1.sandboxId);
          expect(opened.program?.public).toBe(true);
          expect(opened.url).toBe(`https://p3000-${v1.sandboxId}.agent37.app`);
          expect(yield* publicPortsOf(v1.sandboxId)).toEqual([
            { port: 3000, prefix: "p3000", label: "alchemy" },
          ]);
          expect((yield* serve(opened.url, "v2")).revision).toBe("v2");

          const closedProgram = Effect.gen(function* () {
            return { box: yield* asyncSandbox("v2", { port: 8080 }) };
          });
          const { box: closed } = yield* stack.deploy(closedProgram);
          expect(closed.sandboxId).toBe(v1.sandboxId);
          expect(closed.program?.public).toBe(false);
          expect(closed.program?.port).toBe(8080);
          expect(closed.url).toBe(`https://${v1.sandboxId}-8080.agent37.app`);
          expect(yield* publicPortsOf(v1.sandboxId)).toEqual([]);
          expect((yield* sandbox.getTemplate({ name: template })).default_port).toBe(8080);
          expect((yield* serve(closed.url, "v2", key)).revision).toBe("v2");

          expect(allNoop(yield* stack.plan(closedProgram))).toBe(true);

          yield* stack.destroy();
          expect(yield* instanceGone(v1.sandboxId)).toBe(true);
          expect(yield* templateGone(template)).toBe(true);
        }),
      { timeout: 240_000, exclusive: INSTANCES },
    );
  },
);
