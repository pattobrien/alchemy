import * as NamespaceLabs from "@alchemy.run/namespacelabs";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { getBuilderConfiguration } from "@distilled.cloud/namespacelabs/unstable/builder";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const { test } = Test.make({ providers: NamespaceLabs.providers() });

const allNoop = (plan: { resources: Record<string, { action: string }> }) =>
  Object.values(plan.resources).every((node) => node.action === "noop");

const builder = Effect.gen(function* () {
  const amd64 = yield* NamespaceLabs.Builder("Builder", { platform: "linux/amd64" });
  return {
    instanceId: amd64.instanceId,
    endpoint: amd64.endpoint,
    buildkitEndpoint: amd64.buildkitEndpoint,
    fullBuildkitEndpoint: amd64.fullBuildkitEndpoint,
    deadline: amd64.deadline,
  };
});

describe("NamespaceLabs.Builder", { tags: ["live", "provider:namespacelabs"] }, () => {
  test.provider(
    "ensures a builder is running, exposes its endpoints and plans noop",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const ensured = yield* stack.deploy(builder);
        expect(ensured.instanceId).toBeDefined();
        expect(ensured.endpoint).toBeDefined();
        expect(ensured.buildkitEndpoint).toContain("build");
        expect(ensured.fullBuildkitEndpoint).toMatch(/^tcp:\/\//);
        const deadline = Option.fromNullishOr(ensured.deadline).pipe(
          Option.flatMap(DateTime.make),
          Option.map(DateTime.toEpochMillis),
        );
        expect(Option.getOrThrow(deadline)).toBeGreaterThan(yield* Clock.currentTimeMillis);
        const configuration = yield* getBuilderConfiguration({
          platform: "linux/amd64",
          skipBuilderPreSpawn: true,
        });
        expect(configuration.fullBuildkitEndpoint).toBe(ensured.fullBuildkitEndpoint);

        expect(allNoop(yield* stack.plan(builder))).toBe(true);

        yield* stack.destroy();
      }),
    { timeout: 30_000 },
  );
});
