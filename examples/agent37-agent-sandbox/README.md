# Agent37 agent sandbox example

Build a template at deploy time, and create sandboxes from it while the app runs.

- [`src/Images.ts`](./src/Images.ts) — built at deploy: an `Agent37.Template` with a repository cloned and pnpm installed.
- [`src/Api.ts`](./src/Api.ts) — a Cloudflare Worker that creates sandboxes from Repo with `Agent37.CreateSandbox`. `POST /run` runs a command in a fresh sandbox, deleted when the request ends. `/users/<user>/files/<file>` keeps a sandbox per user, found by its metadata on the next request. `DELETE /users/<user>` deletes it.

## Commands

The first two commands sign Alchemy in to Cloudflare and Agent37. Run them once.

```sh
pnpm alchemy profile edit --add Cloudflare
pnpm alchemy profile edit --add Agent37
pnpm --filter agent37-agent-sandbox deploy
pnpm --filter agent37-agent-sandbox test
pnpm --filter agent37-agent-sandbox destroy
```
