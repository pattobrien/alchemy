# Agent37 async program example

A plain Node handler, with no Effect runtime, served from a long-lived Agent37 sandbox.

- [`src/Greeter.ts`](./src/Greeter.ts) — `Agent37.Sandbox` called as a function with `main` pointing at the handler file, and `Agent37.InferEnv` typing its `env`.
- [`src/server.ts`](./src/server.ts) — the handler, reading `GREETING` from its environment.
- [`alchemy.run.ts`](./alchemy.run.ts) — deploys the sandbox. Agent37 builds the handler into a template the sandbox owns and serves it at a public URL.

## Commands

The first command signs Alchemy in to Agent37. Run it once.

```sh
pnpm alchemy profile edit --add Agent37
pnpm --filter agent37-program-async deploy
pnpm --filter agent37-program-async test
pnpm --filter agent37-program-async destroy
```
