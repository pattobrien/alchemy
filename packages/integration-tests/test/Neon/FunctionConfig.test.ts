import { functionEnvironment, functionSlug } from "@alchemy.run/neon/FunctionConfig";
import { describe, expect, test } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const props = { branch: { projectId: "project", branchId: "branch" }, main: "index.ts" };
describe.concurrent("FunctionConfig", () => {
  test.effect.each([
    "NEON_API_KEY",
    "DATABASE_URL",
    "AWS_SECRET_ACCESS_KEY",
    "NEON_AI_GATEWAY_TOKEN",
    "NEON_DATA_API_URL",
    "NEON_BRANCH",
    "ALCHEMY_STAGE",
  ])(
    "rejects overriding injected environment %s",
    (key) =>
      Effect.gen(function* () {
        const rejected = yield* functionEnvironment(
          { ...props, env: { [key]: "must-not-deploy" } },
          [],
        ).pipe(
          Effect.as(false),
          Effect.catchTag("FunctionConfigurationError", () => Effect.succeed(true)),
        );
        expect(rejected).toBe(true);
      }),
    { tags: ["unit", "provider:neon", "provider:neon:function", "local"] },
  );
  test.effect(
    "unwraps redacted application values only at deployment",
    () =>
      Effect.gen(function* () {
        expect(
          yield* functionEnvironment(
            { ...props, env: { APP_TOKEN: Redacted.make("test-token"), OMITTED: undefined } },
            [],
          ),
        ).toEqual({ APP_TOKEN: "test-token" });
      }),
    { tags: ["unit", "provider:neon", "provider:neon:function", "local"] },
  );
  test.effect.each(
    ["contains-hyphen", "Uppercase", "morethan20characterslong", ""].map((slug) => ({
      slug,
      json: JSON.stringify(slug),
    })),
  )(
    "rejects invalid explicit slug $json",
    ({ slug }) =>
      Effect.gen(function* () {
        expect(
          yield* functionSlug("Api", slug).pipe(
            Effect.as(false),
            Effect.catchTag("FunctionConfigurationError", () => Effect.succeed(true)),
          ),
        ).toBe(true);
      }),
    { tags: ["unit", "provider:neon", "provider:neon:function", "local"] },
  );
});
