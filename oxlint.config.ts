import {
  erased,
  nativeOverrides,
  plugins,
  source,
  testFilePatterns,
  tests,
  tooling,
} from "@alchemy.run/lints/configs";
import type { OxlintConfig, OxlintOverride } from "vite-plus/lint";
import benchmark from "./benchmark/container/oxlint.config.ts";
import onePassword from "./packages/1password/oxlint.config.ts";
import acme from "./packages/acme/oxlint.config.ts";
import agent37 from "./packages/agent37/oxlint.config.ts";
import ai from "./packages/ai/oxlint.config.ts";
import alchemy from "./packages/alchemy/oxlint.config.ts";
import archil from "./packages/archil/oxlint.config.ts";
import aws from "./packages/aws/oxlint.config.ts";
import axiom from "./packages/axiom/oxlint.config.ts";
import betterAuth from "./packages/better-auth/oxlint.config.ts";
import boat from "./packages/boat/oxlint.config.ts";
import cloudflare from "./packages/cloudflare/oxlint.config.ts";
import convex from "./packages/convex/oxlint.config.ts";
import daytona from "./packages/daytona/oxlint.config.ts";
import digitalocean from "./packages/digitalocean/oxlint.config.ts";
import docker from "./packages/docker/oxlint.config.ts";
import domain from "./packages/domain/oxlint.config.ts";
import doppler from "./packages/doppler/oxlint.config.ts";
import drizzle from "./packages/drizzle/oxlint.config.ts";
import e2b from "./packages/e2b/oxlint.config.ts";
import effectCluster from "./packages/effect-cluster/oxlint.config.ts";
import fly from "./packages/fly/oxlint.config.ts";
import gcp from "./packages/gcp/oxlint.config.ts";
import git from "./packages/git/oxlint.config.ts";
import github from "./packages/github/oxlint.config.ts";
import hetzner from "./packages/hetzner/oxlint.config.ts";
import infisical from "./packages/infisical/oxlint.config.ts";
import inngest from "./packages/inngest/oxlint.config.ts";
import integrationTests from "./packages/integration-tests/oxlint.config.ts";
import kubernetes from "./packages/kubernetes/oxlint.config.ts";
import limrun from "./packages/limrun/oxlint.config.ts";
import linear from "./packages/linear/oxlint.config.ts";
import modal from "./packages/modal/oxlint.config.ts";
import namespacelabs from "./packages/namespacelabs/oxlint.config.ts";
import neon from "./packages/neon/oxlint.config.ts";
import opencode from "./packages/opencode/oxlint.config.ts";
import pi from "./packages/pi/oxlint.config.ts";
import planetscale from "./packages/planetscale/oxlint.config.ts";
import prisma from "./packages/prisma/oxlint.config.ts";
import railway from "./packages/railway/oxlint.config.ts";
import redis from "./packages/redis/oxlint.config.ts";
import rivet from "./packages/rivet/oxlint.config.ts";
import sql from "./packages/sql/oxlint.config.ts";
import stripe from "./packages/stripe/oxlint.config.ts";
import tailscale from "./packages/tailscale/oxlint.config.ts";
import turso from "./packages/turso/oxlint.config.ts";
import vercel from "./packages/vercel/oxlint.config.ts";
import scripts from "./scripts/oxlint.config.ts";
import stacks from "./stacks/oxlint.config.ts";

// Packages whose published export maps block everything named `internal`.
const blocksInternal = [
  "1password",
  "agent37",
  "ai",
  "archil",
  "aws",
  "boat",
  "cloudflare",
  "convex",
  "daytona",
  "digitalocean",
  "docker",
  "domain",
  "doppler",
  "e2b",
  "effect-cluster",
  "executor",
  "fly",
  "gcp",
  "kubernetes",
  "limrun",
  "linear",
  "modal",
  "namespacelabs",
  "opencode",
  "pi",
  "prisma",
  "rivet",
  "stripe",
];

export const overrides: OxlintOverride[] = [
  { files: testFilePatterns, rules: tests.rules },
  { files: ["packages/*/scripts/**"], rules: tooling.rules },
  { files: ["packages/*/src/Bootstrap.ts", "packages/*/src/Bootstrap/**"], rules: erased.rules },
  ...onePassword,
  ...acme,
  ...agent37,
  ...ai,
  ...alchemy,
  ...archil,
  ...aws,
  ...axiom,
  ...betterAuth,
  ...boat,
  ...cloudflare,
  ...convex,
  ...daytona,
  ...digitalocean,
  ...docker,
  ...domain,
  ...doppler,
  ...drizzle,
  ...e2b,
  ...effectCluster,
  ...fly,
  ...gcp,
  ...git,
  ...github,
  ...hetzner,
  ...infisical,
  ...inngest,
  ...integrationTests,
  ...kubernetes,
  ...limrun,
  ...linear,
  ...modal,
  ...namespacelabs,
  ...neon,
  ...opencode,
  ...pi,
  ...planetscale,
  ...prisma,
  ...railway,
  ...redis,
  ...rivet,
  ...sql,
  ...stripe,
  ...tailscale,
  ...turso,
  ...vercel,
  ...benchmark,
  ...scripts,
  ...stacks,
];

const config: OxlintConfig = {
  plugins: [...plugins],
  ignorePatterns: [
    "submodules/**",
    "packages/alchemy/test/**",
    "packages/integration-tests/test/**",
    "packages/domain/test/**",
    "packages/alchemy-test/**",
    "examples/**",
    "demos/**",
    "**/fixtures/**",
    "**/*.test.ts",
  ],
  rules: {
    ...source.rules,
    // Published packages block `internal/` and `internal.ts`, so only tests may reach into them.
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            regex: `^@alchemy\\.run/(${blocksInternal.join("|")})/(.*/)?internal(/|$)`,
            message: "Package source must not import another package's internal/ or internal.ts.",
          },
        ],
      },
    ],
  },
  overrides: nativeOverrides(overrides),
};

export default config;
