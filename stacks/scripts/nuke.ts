import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

class MissingProfile extends Data.TaggedError("MissingProfile")<{ readonly message: string }> {}

interface Preset {
  readonly flags: ReadonlyArray<string>;
  readonly include: ReadonlyArray<string>;
  readonly exclude: ReadonlyArray<string>;
  readonly filter: ReadonlyArray<string>;
}

// AWS.BackupSearch.SearchJob: AWS retains search-job records ~7 days; no delete API
// Cloudflare.Cache.RegionalTieredCache / Cloudflare.Logs.RetentionFlag /
// Cloudflare.AI.SecuritySettings: zone-singleton settings that always exist
// on entitled zones — delete restores the pre-management value (a no-op
// when enumerated), so the census would flag them forever.
// Cloudflare.AI.Gateway "default": auto-provisioned by Cloudflare when an AI Search
// instance is created; recreated on demand, so deleting it just churns.
// AWS.Logs.LogGroup /aws-glue/*: shared, service-managed groups Glue auto-creates
// for every crawler/job in the account. Glue Crawler/Job providers reap only
// their own streams in them; the empty groups themselves are spared.
// Cloudflare API tokens: user tokens are never touched (the team's hand-made
// superuser tokens live there). Account tokens are only deleted when their
// name matches the engine-generated physical-name pattern (ends in 16 base32
// chars) or is the old distilled SDK test leak; hand-named tokens (CI, team,
// Cloudflare-managed) are spared because tokens carry no ownership marker.
// Cloudflare.Email.Address alchemy-list-test@: standing test address — Cloudflare
// refuses to delete an address for ~15 min after creation (code 2032), so the
// EmailAddress test retains and re-adopts it instead of create/destroy churn.
// Daytona API keys "alchemy": the team's own key, not a
// test leak. Keys carry no ownership marker, so it is spared by name.
// AWS.IAM.AccessKey: lists every IAM user's keys, and keys carry no ownership
// marker, so a hand-made user's key (a person's CLI credentials) was deleted
// with the test leaks. Only keys of users with an engine-generated name (ending
// in 16 base32 chars) are deleted; IAM users themselves are never touched.
// AWS.KMS.Key "Alchemy state store key": the state stores' own keys. They
// encrypt the alchemy-state table and buckets, and every secret in the
// account's state is sealed under one; scheduling one for deletion makes the
// state table INACCESSIBLE and its secrets unreadable. Their aliases
// (alias/alchemy-state*) go with them: deleting one makes the next state-store
// bootstrap mint a new key instead of reusing the existing one.
const cloud: Preset = {
  flags: ["--concurrency", "32", "--timeout", "1800"],
  include: [],
  exclude: [
    "AWS.BackupSearch.SearchJob",
    "Cloudflare.Zone*",
    "Cloudflare.Account*",
    "Cloudflare.DNS*",
    "Cloudflare.Ssl.UniversalSsl",
    "Cloudflare.Cache.RegionalTieredCache",
    "Cloudflare.Logs.RetentionFlag",
    "Cloudflare.AI.SecuritySettings",
    "Cloudflare.ApiToken.UserApiToken",
    "Cloudflare.Secret*",
    "Cloudflare.Organization.*",
    "AWS.IAM.User",
    "AWS.IAM.SAMLProvider",
    "AWS.IAM.OpenIDConnectProvider",
    "AWS.IAM.AccountAlias",
    "AWS.IAM.AccountPasswordPolicy",
    "AWS.IAM.LoginProfile",
    "AWS.IdentityCenter*",
    "AWS.Organizations.*",
    "AWS.IAM.ServiceLinkedRole",
    "AWS.LakeFormation.*",
    "AWS.Notifications.*",
    "AWS.NotificationsContacts.*",
    "AWS.ApiGateway.Account",
  ],
  filter: [
    'resource.Type === "Cloudflare.Worker" && (resource.workerName?.startsWith("alchemy-state") || resource.workerName === "Api" || ["alchemy-website-preview","alchemy-website-main","alchemy-website-prod"].includes(resource.workerName))',
    'resource.Type === "AWS.IAM.Role" && (["alchemy-github-actions", "distilled-github-oidc-role"].includes(resource.roleName) || resource.roleName?.startsWith("AWSReservedSSO"))',
    'resource.Type === "AWS.S3.Bucket" && (String(resource.bucketName).startsWith("alchemy-state") || String(resource.bucketName).startsWith("alchemy-assets"))',
    'typeof resource.name === "string" && (resource.name.startsWith("DO-NOT-DELETE") || resource.name.startsWith("AppConfig.") || resource.name.startsWith("system_") || ["primary","AwsDataCatalog","DefaultConfiguration","Default","default","open-access","default.dax1.0"].includes(resource.name))',
    'resource.Type === "Cloudflare.ApiToken.AccountApiToken" && !(/^(?=.{17,64}$)[A-Za-z0-9-]*-[a-z2-7]{16}$|^[A-Za-z0-9-]{48}[a-z2-7]{16}$/.test(String(resource.name)) || resource.name === "distilled-cf-accounts-empty-policies")',
    'resource.Type === "Cloudflare.AI.Gateway" && resource.gatewayId === "default"',
    'resource.Type === "Cloudflare.Email.Address" && resource.email === "alchemy-list-test@alchemy-test-2.us"',
    'String(resource.logGroupName).startsWith("/aws/vendedlogs/b2bi/")',
    'resource.Type === "AWS.Logs.LogGroup" && String(resource.logGroupName).startsWith("/aws-glue/")',
    'resource.Type === "GCP.Storage.Bucket" && String(resource.bucketName).startsWith("alchemy-state-")',
    'resource.Type === "AWS.KMS.Key" && String(resource.description).startsWith("Alchemy state store key")',
    'resource.Type === "AWS.KMS.Alias" && String(resource.aliasName).startsWith("alias/alchemy-state")',
    'resource.Type === "Daytona.ApiKey" && ["alchemy"].includes(resource.name)',
    'resource.Type === "AWS.IAM.AccessKey" && !/[a-z2-7]{16}$/.test(String(resource.userName))',
  ],
};

// Clears the floci local emulator: enumerates every LOCALLY EMULATED AWS
// resource (`--local`) and deletes it. Only providers registered with both a
// live and a local implementation participate, so the real cloud is never
// touched and no cloud credentials are needed.
//
// `--include 'AWS.*'` keeps the run to floci. Drop it to also sweep the
// Cloudflare local runtime (workerd instances alive in this process — always
// empty from a fresh CLI invocation, so it just costs a build).
//
// --- What is spared, and why -----------------------------------------------
//
// The emulator, like a real account, has always-present singletons. Deleting
// them either fails or is a no-op that re-enumerates on the next run, so a
// run would never converge to "nothing to delete":
//
//   AWS.ApiGateway.Account   account-level settings object; get-account always
//                            answers, so it lists forever
//   AwsDataCatalog           Athena's built-in catalog (delete is rejected)
//   default                  the Scheduler schedule group, the RDS DB subnet
//                            group, and friends — recreated by the emulator
//
// AWS.EC2.SecurityGroupRule is excluded because of a floci bug: deleting a
// security group leaves its rules behind in DescribeSecurityGroupRules, and
// those orphans can never be revoked (RevokeSecurityGroupIngress fails with
// InvalidGroup.NotFound because the group is gone). They accumulate and make
// every run report ~80 rules to delete that "succeed" and come straight back.
// Deleting the group already removes the rules functionally; only the listing
// is dirty. Reproduce with:
//   aws --endpoint-url http://localhost:4566 ec2 describe-security-group-rules
//
// floci's own internals are spared for the same convergence reason:
//   floci-*                    the emulator's internal buckets (Athena results, ...)
//   awslambda-us-east-1-tasks  the emulator's Lambda task store
const local: Preset = {
  flags: ["--local", "--concurrency", "32", "--timeout", "60"],
  include: ["AWS.*"],
  exclude: ["AWS.ApiGateway.Account", "AWS.EC2.SecurityGroupRule"],
  filter: [
    '["default", "AwsDataCatalog", "primary", "Default", "DefaultConfiguration"].includes(resource.LogicalId)',
    'resource.Type === "AWS.S3.Bucket" && (String(resource.bucketName).startsWith("floci-") || String(resource.bucketName) === "awslambda-us-east-1-tasks")',
  ],
};

const hasProfile = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const missing = new MissingProfile({ message: "--profile requires a profile name." });
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "--") return false;
      if (arg === "--profile") {
        const value = args[i + 1];
        if (value === undefined || value === "" || value.startsWith("-")) return yield* missing;
        return true;
      }
      if (arg.startsWith("--profile=")) {
        if (arg === "--profile=") return yield* missing;
        return true;
      }
    }
    return false;
  });

const program = Effect.gen(function* () {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner;
  const argv = yield* Effect.sync(() => process.argv.slice(2));
  const isLocal = argv[0] === "--local";
  const args = isLocal ? argv.slice(1) : argv;
  if (!isLocal && !(yield* hasProfile(args))) {
    return yield* new MissingProfile({
      message: "pass --profile <name> explicitly to nuke resources.",
    });
  }
  const preset = isLocal ? local : cloud;
  const child = yield* spawner.spawn(
    ChildProcess.make(
      "pnpm",
      [
        "alchemy",
        "unsafe",
        "nuke",
        "--config",
        "./src/nuke.ts",
        ...preset.flags,
        ...preset.include.flatMap((value) => ["--include", value]),
        ...preset.exclude.flatMap((value) => ["--exclude", value]),
        ...preset.filter.flatMap((value) => ["--filter", value]),
        ...args,
      ],
      {
        cwd: path.join(import.meta.dirname, ".."),
        extendEnv: true,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      },
    ),
  );
  const exitCode = yield* child.exitCode;
  yield* Effect.sync(() => {
    process.exitCode = exitCode;
  });
}).pipe(
  Effect.scoped,
  Effect.catchTag("MissingProfile", (error) =>
    Console.error(`Error: ${error.message}`).pipe(
      Effect.andThen(
        Effect.sync(() => {
          process.exitCode = 1;
        }),
      ),
    ),
  ),
);

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
