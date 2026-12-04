# @alchemy.run/agent37

[Agent37](https://www.agent37.com) for [Alchemy](https://alchemy.run). Agent37 runs sandboxes: persistent, isolated computers built from a template, with an HTTPS URL for every port. A sandbox keeps its disk across restarts, sleeps, stops and template changes. Agent37's API calls a sandbox an instance; in Alchemy it is `Agent37.Sandbox`. Declare sandboxes and templates in your Stack, run a program in a sandbox, and create sandboxes from a Worker.

```sh
npm install alchemy @alchemy.run/agent37 effect
```

Alchemy signs in to Agent37 with one workspace API key. Store it with `alchemy profile edit --add Agent37`, or set `AGENT37_API_KEY`.

A sandbox that runs a program. Alchemy bundles it, has Agent37 build it into a template the sandbox owns, and serves its port at a public URL. The program counts visits in a file on the sandbox's disk:

```typescript
// src/Api.ts
import * as Agent37 from "@alchemy.run/agent37";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const VISITS_FILE = "/data/visits.txt";

export default class Api extends Agent37.Sandbox<Api>()(
  "Api",
  { main: import.meta.url, public: true, mountPath: "/data" },
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return {
      fetch: Effect.gen(function* () {
        const previous = yield* fs
          .readFileString(VISITS_FILE)
          .pipe(Effect.orElseSucceed(() => "0"));
        const visits = Number(previous) + 1;
        yield* fs.writeFileString(VISITS_FILE, String(visits));
        return yield* HttpServerResponse.json({ visits });
      }).pipe(Effect.orDie),
    };
  }),
) {}
```

```typescript
// alchemy.run.ts
import * as Agent37 from "@alchemy.run/agent37";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Api from "./src/Api.ts";

export default Alchemy.Stack(
  "Agent37SandboxExample",
  { providers: Agent37.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url, sandboxId: api.sandboxId };
  }),
);
```

A deploy that changes the code builds a new revision of the template and moves the sandbox onto it. The sandbox keeps its id, its URL and the data under `mountPath`.

For a sandbox per request or per task, declare a template and bind `Agent37.CreateSandbox(Repo)` in a Worker. Each sandbox starts from the template's image:

```typescript
// src/Images.ts
import * as Agent37 from "@alchemy.run/agent37";
import * as Dockerfile from "@alchemy.run/docker/Dockerfile";

export const REPO = "/opt/repo";

export const Repo = Agent37.Template("Repo", {
  dockerfile: Dockerfile.inline`
    FROM node:24-bookworm-slim
    RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
      && rm -rf /var/lib/apt/lists/*
    RUN npm install -g pnpm
    RUN git clone --depth 1 https://github.com/sindresorhus/is /opt/repo
    USER node
    WORKDIR /home/node
    CMD ["sleep", "infinity"]
  `,
});
```

```typescript
const sandboxes = yield* Agent37.CreateSandbox(Repo);

const sandbox = yield* Effect.acquireRelease(sandboxes.create(), (sandbox) =>
  Effect.ignore(sandbox.delete()),
);
const result = yield* sandbox.exec("pnpm --version", { cwd: REPO, timeout: "1 minute" });
```

Provide `Agent37.CreateSandboxHttp` on the Worker. To run commands and read files in one sandbox the Stack declares, bind `Agent37.ConnectSandbox(sandbox)` and provide `Agent37.ConnectSandboxHttp` instead.

Docs: [alchemy.run/agent37](https://alchemy.run/agent37) · [AI sandboxes on Agent37](https://alchemy.run/ai/agent37). Reference: [alchemy.run/providers](https://alchemy.run/providers).
