import { SANDBOX_KEY_LABEL } from "@alchemy.run/ai/NamespaceLabs";
import * as NamespaceLabs from "@alchemy.run/namespacelabs";
import { expect } from "@alchemy.run/test";
import * as privateDevbox from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

export const outOfBand = Effect.provide(
  NamespaceLabs.fromAuthProvider().pipe(Layer.provide(NamespaceLabs.NamespaceLabsAuth)),
);

export const Exec = Schema.Struct({
  exitCode: Schema.Number,
  stdout: Schema.String,
  stderr: Schema.String,
});

export const Ok = Schema.Struct({ ok: Schema.Boolean });

class NotPropagated extends Data.TaggedError("NotPropagated")<{ readonly status: number }> {}

export interface Deployed {
  readonly url: string;
  readonly stage: string;
}

export const makeSuite = <E, R>(stackName: string, deployed: Effect.Effect<Deployed, E, R>) => {
  const call = <S extends Schema.Top>(
    path: string,
    schema: S,
    query: Record<string, string> = {},
  ) =>
    Effect.gen(function* () {
      const { url } = yield* deployed;
      const client = yield* HttpClient.HttpClient;
      const response = yield* client
        .execute(HttpClientRequest.get(`${url}${path}`, { urlParams: query }))
        .pipe(
          Effect.flatMap((res) =>
            res.status === 404 || res.status === 503 || res.status === 522
              ? Effect.fail(new NotPropagated({ status: res.status }))
              : Effect.succeed(res),
          ),
          Effect.retry({
            while: (error) => error._tag === "NotPropagated",
            schedule: Schedule.exponential("500 millis"),
            times: 8,
          }),
        );
      const text = yield* response.text;
      expect({ path, status: response.status, text }).toMatchObject({ path, status: 200 });
      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);
    });

  const live = (labels: Record<string, string>) =>
    Effect.gen(function* () {
      const { stage } = yield* deployed;
      const found = yield* Stream.runCollect(
        privateDevbox.list.items({
          matchLabels: Object.entries({
            ...labels,
            "alchemy.stack": stackName,
            "alchemy.stage": stage,
          }).map(([name, value]) => ({ anyOf: [{ name, value, op: "EQUAL" }] })),
        }),
      );
      return Array.from(found).filter((devbox) => devbox.destroyedAt === undefined);
    });

  const devboxesOf = (key: string) => live({ [SANDBOX_KEY_LABEL]: key });

  const onlyDevboxOf = (key: string) =>
    Effect.gen(function* () {
      const found = yield* devboxesOf(key);
      expect(found.map((devbox) => devbox.name)).toHaveLength(1);
      const [devbox] = found;
      if (devbox === undefined) return yield* Effect.die(`no devbox for ${key}`);
      return devbox;
    });

  const expectGone = (name: string) =>
    privateDevbox.fetch({ name }).pipe(
      Effect.map((response) => response.devbox?.destroyedAt),
      Effect.catchTag("DevboxNotFound", () => Effect.succeed("not found")),
      Effect.map((gone) => expect({ name, gone }).toEqual({ name, gone: expect.any(String) })),
    );

  const withinBudget = (key: string) =>
    Effect.gen(function* () {
      const others = (yield* live({})).filter(
        (devbox) =>
          !devbox.labels.some((label) => label.name === SANDBOX_KEY_LABEL && label.value === key),
      );
      expect(others.map((devbox) => devbox.name).length).toBeLessThanOrEqual(1);
    });

  const instanceOf = (name: string) =>
    Effect.map(
      privateDevbox.fetch({ name, returnActivatedInstance: true }),
      (response) => response.instanceId,
    );

  return { call, devboxesOf, onlyDevboxOf, expectGone, withinBudget, instanceOf };
};
