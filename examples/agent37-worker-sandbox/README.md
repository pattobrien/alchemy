# Agent37 Worker sandbox example

A Cloudflare Worker that runs commands and reads and writes files in one Agent37 sandbox the Stack declares.

- [`src/Box.ts`](./src/Box.ts) — a sandbox on Agent37's base template. It sleeps after 15 idle minutes.
- [`src/Api.ts`](./src/Api.ts) — a Worker that binds `Agent37.ConnectSandbox(Box)`. `POST /exec` runs the request body as a command in the sandbox. `PUT /files/<name>` writes the body to `notes/<name>`, and `GET /files/<name>` reads it back.

## Commands

The first two commands sign Alchemy in to Cloudflare and Agent37. Run them once.

```sh
pnpm alchemy profile edit --add Cloudflare
pnpm alchemy profile edit --add Agent37
pnpm --filter agent37-worker-sandbox deploy
pnpm --filter agent37-worker-sandbox test
pnpm --filter agent37-worker-sandbox destroy
```
