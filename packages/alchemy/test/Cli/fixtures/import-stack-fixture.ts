import { Stack } from "alchemy/Stack";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import { TestLayers } from "../../test.resources.ts";

export default Stack(
  "import-stack-fixture",
  {
    providers: TestLayers(),
    state: State.inMemoryState(),
  },
  Effect.succeed("import-stack-fixture"),
);
