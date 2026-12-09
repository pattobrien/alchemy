import { decodeFunctionTriggerEvent } from "@alchemy.run/neon/FunctionTriggerEvent";
import { describe, expect, test } from "@alchemy.run/test";
import * as Effect from "effect/Effect";

const payload = {
  version: 1,
  invocation_id: "occurrence",
  trigger: { type: "schedule", id: "trigger-test", name: "Nightly" },
  data: { scheduled_at: "2026-09-17T00:00:00Z" },
};
const request = (
  body: unknown,
  headers: Record<string, string> = { "x-neon-trigger-invocation-id": "occurrence" },
) =>
  new Request("https://example.test/jobs", { method: "POST", headers, body: JSON.stringify(body) });

describe.concurrent("FunctionTriggerEvent", () => {
  test.effect(
    "validates the versioned schedule envelope and attested header",
    () =>
      Effect.gen(function* () {
        const event = yield* decodeFunctionTriggerEvent(yield* Effect.sync(() => request(payload)));
        expect(event).toEqual(payload);
      }),
    { tags: ["unit", "provider:neon", "provider:neon:function", "local"] },
  );

  test.effect.each<{
    readonly name: string;
    readonly body: unknown;
    readonly headers: Record<string, string>;
    readonly status: number;
  }>([
    { name: "missing attestation", body: payload, headers: {}, status: 403 },
    {
      name: "mismatched attestation",
      body: payload,
      headers: { "x-neon-trigger-invocation-id": "other" },
      status: 403,
    },
    {
      name: "future version",
      body: { ...payload, version: 2 },
      headers: { "x-neon-trigger-invocation-id": "occurrence" },
      status: 400,
    },
    {
      name: "unknown discriminator",
      body: { ...payload, trigger: { ...payload.trigger, type: "other" } },
      headers: { "x-neon-trigger-invocation-id": "occurrence" },
      status: 400,
    },
  ])(
    "$name",
    ({ body, headers, status }) =>
      Effect.gen(function* () {
        const result = yield* decodeFunctionTriggerEvent(
          yield* Effect.sync(() => request(body, headers)),
        ).pipe(
          Effect.as(200),
          Effect.catchTag("FunctionTriggerEventError", (error) => Effect.succeed(error.status)),
        );
        expect(result).toBe(status);
      }),
    { tags: ["unit", "provider:neon", "provider:neon:function", "local"] },
  );
});
