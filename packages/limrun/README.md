# @alchemy.run/limrun

[Limrun](https://limrun.com) for [Alchemy](https://alchemy.run). Limrun runs macOS virtual machines in the cloud and ends each one after it goes idle. Declare sandboxes in your Stack, run programs in them, and create sandboxes from any Worker or Lambda.

```sh
npm install alchemy @alchemy.run/limrun effect
```

A sandbox that runs a program. Alchemy bundles it for Node.js, uploads it into the virtual machine and starts it there:

```typescript
// src/Api.ts
import * as Limrun from "@alchemy.run/limrun";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export default class Api extends Limrun.Sandbox<Api>()(
  "Api",
  { main: import.meta.url, inactivityTimeout: "3 minutes", hardTimeout: "10 minutes" },
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = "visits.txt";
    return {
      fetch: Effect.gen(function* () {
        const previous = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => "0"));
        const visits = Number(previous) + 1;
        yield* fs.writeFileString(file, String(visits));
        const platform = yield* Effect.sync(() => process.platform);
        return yield* HttpServerResponse.json({ visits, platform });
      }).pipe(Effect.orDie),
    };
  }),
) {}
```

```typescript
// alchemy.run.ts
import * as Limrun from "@alchemy.run/limrun";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Api from "./src/Api.ts";

export default Alchemy.Stack(
  "LimrunProgramExample",
  { providers: Limrun.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* Api;
    return { sandboxId: api.sandboxId };
  }),
);
```

A deploy that changes the code restarts the program in the same sandbox. The program listens inside the virtual machine only; Limrun gives it no public URL.

For a sandbox per request or per task, bind `Limrun.CreateSandbox()` in a Worker or Lambda:

```typescript
const sandboxes = yield* Limrun.CreateSandbox();

// per request
const sandbox = yield* Effect.acquireRelease(
  sandboxes.create({ inactivityTimeout: "3 minutes" }),
  (sandbox) => Effect.ignore(sandbox.delete()),
);
const result = yield* sandbox.exec("sw_vers -productVersion");
```

Limrun has no API to mint or scope an API key, so each host gets the deployer's key as a secret.

Docs: [alchemy.run/limrun](https://alchemy.run/limrun) · [Setup](https://alchemy.run/limrun/setup). Reference: [alchemy.run/providers](https://alchemy.run/providers).
