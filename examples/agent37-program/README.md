# Agent37 program example

An Effect HTTP program served from a long-lived Agent37 sandbox.

- [`src/Api.ts`](./src/Api.ts) — `Agent37.Sandbox` in its class form: Alchemy bundles the program, has Agent37 build it into a template the sandbox owns, and serves it at a public URL. It counts visits in a file under `/data`, where the sandbox's disk is mounted.
- [`alchemy.run.ts`](./alchemy.run.ts) — deploys the sandbox and returns its URL and id. A code change builds a new revision of the template and moves the sandbox onto it, keeping its id, URL and disk.

## Commands

The first command signs Alchemy in to Agent37. Run it once.

```sh
pnpm alchemy profile edit --add Agent37
pnpm --filter agent37-program deploy
pnpm --filter agent37-program test
pnpm --filter agent37-program destroy
```
