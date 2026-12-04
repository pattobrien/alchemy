import type * as Layer from "effect/Layer";
import { expectTypeOf } from "vite-plus/test";
import { providers } from "../../../src/Command/Providers.ts";

type Requirements<L> = L extends Layer.Layer<infer _ROut, infer _E, infer RIn> ? RIn : never;

expectTypeOf<Requirements<ReturnType<typeof providers>>>().not.toBeUnknown();
expectTypeOf<Requirements<ReturnType<typeof providers>>>().not.toBeAny();
