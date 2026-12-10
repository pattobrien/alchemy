// Supply fake credentials for every built-in auth provider, without writing profiles.
// Usage: vp run fake-profiles vp run test --tags local
// Environment credentials override saved profiles. Endpoint overrides are preserved
// so the wrapped command can use local emulators. This does not redirect cloud APIs.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

const program = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner;
  const [command, ...args] = yield* Effect.sync(() => process.argv.slice(2));
  if (command === undefined) {
    yield* Console.error("Usage: vp run fake-profiles <command> [args...]");
    return yield* Effect.sync(() => {
      process.exitCode = 2;
    });
  }
  const region = yield* Config.String("AWS_REGION").pipe(
    Config.orElse(() => Config.String("AWS_DEFAULT_REGION")),
    Config.withDefault("us-east-1"),
  );
  const githubToken = "alchemy-fake-local-github-token";
  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      extendEnv: true,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: {
        AWS_ACCESS_KEY_ID: "AKIAFAKELOCALTESTONLY",
        AWS_SECRET_ACCESS_KEY: "alchemy-fake-local-secret-access-key",
        AWS_SESSION_TOKEN: "alchemy-fake-local-session-token",
        AWS_ACCOUNT_ID: "000000000000",
        AWS_REGION: region,
        AWS_DEFAULT_REGION: region,

        AXIOM_TOKEN: "alchemy-fake-local-axiom-token",
        AXIOM_API_KEY: "alchemy-fake-local-axiom-token",
        AXIOM_ORG_ID: "alchemy-local",

        VERCEL_TOKEN: "alchemy-fake-local-vercel-token",

        AZURE_TENANT_ID: "00000000-0000-0000-0000-000000000000",
        AZURE_CLIENT_ID: "00000000-0000-0000-0000-000000000000",
        AZURE_CLIENT_SECRET: "alchemy-fake-local-azure-client-secret",
        AZURE_SUBSCRIPTION_ID: "00000000-0000-0000-0000-000000000000",

        CLOUDFLARE_ACCOUNT_ID: "00000000000000000000000000000000",
        CLOUDFLARE_API_TOKEN: "alchemy-fake-local-cloudflare-token",
        CLOUDFLARE_API_KEY: "alchemy-fake-local-cloudflare-key",
        CLOUDFLARE_EMAIL: "alchemy-local@example.invalid",
        CLOUDFLARE_ACCOUNT_EMAIL: "alchemy-local@example.invalid",

        DOPPLER_TOKEN: "alchemy-fake-local-doppler-token",
        E2B_API_KEY: "alchemy-fake-local-e2b-api-key",
        FLY_API_TOKEN: "alchemy-fake-local-fly-token",

        GITHUB_ACCESS_TOKEN: githubToken,
        GITHUB_TOKEN: githubToken,
        GH_TOKEN: githubToken,
        GH_ENTERPRISE_TOKEN: githubToken,
        GITHUB_ENTERPRISE_TOKEN: githubToken,

        HCLOUD_TOKEN: "alchemy-fake-local-hetzner-token",
        DAYTONA_API_KEY: "alchemy-fake-local-daytona-key",
        MODAL_TOKEN_ID: "ak-alchemy-fake-local",
        MODAL_TOKEN_SECRET: "as-alchemy-fake-local",
        INFISICAL_TOKEN: "alchemy-fake-local-infisical-token",
        CONVEX_ACCESS_TOKEN: "alchemy-fake-local-convex-token",
        NEON_API_KEY: "alchemy-fake-local-neon-key",
        ARCHIL_API_KEY: "alchemy-fake-local-archil-key",
        BOAT_API_KEY: "boat_alchemy-fake-local-key",
        LIM_API_KEY: "lim_alchemy-fake-local-key",
        AGENT37_API_KEY: "sk_live_alchemy-fake-local-key",

        PLANETSCALE_API_TOKEN_ID: "alchemy-fake-local-planetscale-id",
        PLANETSCALE_API_TOKEN: "alchemy-fake-local-planetscale-token",
        PLANETSCALE_ORGANIZATION: "alchemy-local",

        PRISMA_SERVICE_TOKEN: "alchemy-fake-local-prisma-token",
        PRISMA_API_TOKEN: "alchemy-fake-local-prisma-token",
        RAILWAY_API_TOKEN: "alchemy-fake-local-railway-token",
        STRIPE_API_KEY: "sk_test_alchemy_fake_local",
        POLAR_ACCESS_TOKEN: "polar_oat_alchemy_fake_local",
      },
    }),
  );
  const exitCode = yield* child.exitCode;
  yield* Effect.sync(() => {
    process.exitCode = exitCode;
  });
}).pipe(Effect.scoped);

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
