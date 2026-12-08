import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Provider from "alchemy/Provider";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Resource } from "alchemy/Resource";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";

interface Guarded extends Resource<"Test.Guarded", { revision: number }, { revision: number }> {}
const Guarded = Resource<Guarded>("Test.Guarded");

const seen: Array<boolean | undefined> = [];
const { test } = Test.make({
  state: inMemoryState(),
  providers: Provider.succeed(Guarded, {
    list: () => Effect.succeed([]),
    reconcile: ({ news, protected: isProtected }) =>
      Effect.sync(() => {
        seen.push(isProtected);
        return { revision: news.revision };
      }),
    delete: () => Effect.void,
  }),
});

test.provider(
  "reconcile sees whether the resource is declared with protect()",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      seen.length = 0;

      yield* stack.deploy(Guarded("Guard", { revision: 1 }).pipe(RemovalPolicy.protect()));
      yield* stack.deploy(Guarded("Guard", { revision: 2 }).pipe(RemovalPolicy.protect()));
      // Dropping protect() releases it in the same deploy.
      yield* stack.deploy(Guarded("Guard", { revision: 3 }));
      expect(seen).toEqual([true, true, false]);

      yield* stack.destroy();
    }),
  { tags: ["unit", "local"] },
);
