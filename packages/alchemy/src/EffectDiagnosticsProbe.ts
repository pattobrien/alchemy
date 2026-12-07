import * as Effect from "effect/Effect";

export const probe = Effect.asVoid(Effect.map(Effect.succeed(1), (n) => n + 1));
