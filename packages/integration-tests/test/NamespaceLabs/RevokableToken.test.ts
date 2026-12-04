import * as NamespaceLabs from "@alchemy.run/namespacelabs";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { listRevokableTokens } from "@distilled.cloud/namespacelabs/unstable/iam_token";
import { fetch, list } from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: NamespaceLabs.providers() });

const actionOf = (plan: { resources: Record<string, { action: string }> }) =>
  plan.resources.Token?.action;

const as = (value: Redacted.Redacted<string>) => Effect.provide(NamespaceLabs.fromToken(value));

const rejected = (value: Redacted.Redacted<string>) =>
  list({}).pipe(
    as(value),
    Effect.as(false),
    Effect.catchTag("Unauthenticated", () => Effect.succeed(true)),
    Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until: (gone) => gone, times: 15 }),
  );

const activeTokenIds = Stream.runCollect(listRevokableTokens.items({})).pipe(
  Effect.map((tokens) =>
    tokens.filter((token) => token.state === "ACTIVE").map((token) => token.tokenId),
  ),
);

const epochMillis = (iso: string | undefined) =>
  Option.fromNullishOr(iso).pipe(
    Option.flatMap(DateTime.make),
    Option.map(DateTime.toEpochMillis),
    Option.getOrThrow,
  );

const remainingMinutes = (iso: string | undefined) =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => (epochMillis(iso) - now) / 60_000));

const token = (grants: NamespaceLabs.Grant[], lifetime: Duration.Input) =>
  NamespaceLabs.RevokableToken("Token", { grants, lifetime });

const listOnly: NamespaceLabs.Grant[] = [{ resourceType: "devbox", actions: ["list"] }];

describe.sequential(
  "NamespaceLabs.RevokableToken",
  { tags: ["live", "provider:namespacelabs"] },
  () => {
    test.provider(
      "mints a scoped token, replaces it on new grants and revokes it on destroy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const created = yield* stack.deploy(token(listOnly, "2 hours"));
          expect(created.tokenId).toMatch(/^tok_/);
          yield* list({}).pipe(as(created.value));
          const denied = yield* fetch({ name: "alchemy-it-no-such-devbox" }).pipe(
            as(created.value),
            Effect.flip,
          );
          expect(denied._tag).toBe("PermissionDenied");

          const replaced = yield* stack.deploy(
            token([{ resourceType: "devbox", actions: ["list", "fetch"] }], "2 hours"),
          );
          expect(replaced.tokenId).not.toBe(created.tokenId);
          expect(yield* rejected(created.value)).toBe(true);
          const found = yield* fetch({ name: "alchemy-it-no-such-devbox" }).pipe(
            as(replaced.value),
            Effect.flip,
          );
          expect(found._tag).toBe("DevboxNotFound");

          yield* stack.destroy();
          expect(yield* rejected(replaced.value)).toBe(true);
          const active = yield* activeTokenIds;
          expect(active).not.toContain(created.tokenId);
          expect(active).not.toContain(replaced.tokenId);
        }),
      { timeout: 30_000 },
    );

    test.provider(
      "extends a token in place without changing its stables, replaces it when its lifetime shrinks, and rejects an out-of-range lifetime at plan",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const created = yield* stack.deploy(token(listOnly, "2 hours"));
          expect(yield* remainingMinutes(created.expiresAt)).toBeGreaterThan(118);
          expect(actionOf(yield* stack.plan(token(listOnly, "2 hours")))).toBe("noop");

          expect(actionOf(yield* stack.plan(token(listOnly, "6 hours")))).toBe("update");
          const extended = yield* stack.deploy(token(listOnly, "6 hours"));
          expect(extended.tokenId).toBe(created.tokenId);
          expect(extended.name).toBe(created.name);
          expect(extended.createdAt).toBe(created.createdAt);
          expect(Redacted.value(extended.value) === Redacted.value(created.value)).toBe(true);
          expect(yield* remainingMinutes(extended.expiresAt)).toBeGreaterThan(358);
          yield* list({}).pipe(as(extended.value));

          expect(actionOf(yield* stack.plan(token(listOnly, "1 hour")))).toBe("replace");
          const shrunk = yield* stack.deploy(token(listOnly, "1 hour"));
          expect(shrunk.tokenId).not.toBe(created.tokenId);
          expect(yield* remainingMinutes(shrunk.expiresAt)).toBeLessThan(61);
          expect(yield* rejected(created.value)).toBe(true);

          const outOfRange = yield* stack.plan(token(listOnly, "400 days")).pipe(Effect.flip);
          expect(outOfRange._tag).toBe("NamespaceLabs.RevokableTokenLifetimeOutOfRange");

          yield* stack.destroy();
          expect(yield* rejected(shrunk.value)).toBe(true);
          expect(yield* activeTokenIds).not.toContain(shrunk.tokenId);
        }),
      { timeout: 30_000 },
    );

    test.provider(
      "replaces a token whose expiry has passed instead of updating it",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const first = yield* stack.deploy(token(listOnly, "1 minute"));
          const wait = epochMillis(first.expiresAt) - (yield* Clock.currentTimeMillis) + 5_000;
          yield* Effect.sleep(Duration.millis(Math.max(wait, 0)));

          expect(actionOf(yield* stack.plan(token(listOnly, "1 minute")))).toBe("replace");
          const second = yield* stack.deploy(token(listOnly, "1 minute"));
          expect(second.tokenId).not.toBe(first.tokenId);
          yield* list({}).pipe(as(second.value));

          yield* stack.destroy();
          expect(yield* rejected(second.value)).toBe(true);
          const active = yield* activeTokenIds;
          expect(active).not.toContain(first.tokenId);
          expect(active).not.toContain(second.tokenId);
        }),
      { timeout: 150_000 },
    );
    test.provider(
      "replaces a token whose grants depend on a value replaced in the same deploy",
      (stack) =>
        Effect.gen(function* () {
          const pair = (upstream: NamespaceLabs.Grant[]) =>
            Effect.gen(function* () {
              const a = yield* NamespaceLabs.RevokableToken("Upstream", {
                grants: upstream,
                lifetime: "1 hour",
              });
              const b = yield* NamespaceLabs.RevokableToken("Dependent", {
                grants: [{ resourceType: "devbox", resourceId: a.tokenId, actions: ["fetch"] }],
                lifetime: "1 hour",
              });
              return { a: a.tokenId, b: b.tokenId };
            });
          const grantedIds = (tokenId: string) =>
            Stream.runCollect(listRevokableTokens.items({})).pipe(
              Effect.map((tokens) =>
                tokens
                  .filter((token) => token.tokenId === tokenId)
                  .flatMap((token) => token.permissions.map((grant) => grant.resourceId)),
              ),
            );

          yield* stack.destroy();

          const v1 = yield* stack.deploy(pair(listOnly));
          expect(yield* grantedIds(v1.b)).toEqual([v1.a]);

          const v2 = yield* stack.deploy(
            pair([{ resourceType: "devbox", actions: ["list", "fetch"] }]),
          );
          expect(v2.a).not.toBe(v1.a);
          expect(yield* grantedIds(v2.b)).toEqual([v2.a]);
          expect(yield* activeTokenIds).not.toContain(v1.b);

          yield* stack.destroy();
          const active = yield* activeTokenIds;
          expect(active).not.toContain(v2.a);
          expect(active).not.toContain(v2.b);
        }),
      { timeout: 30_000 },
    );
  },
);
