import * as NamespaceLabs from "@alchemy.run/namespacelabs";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import {
  deleteProfile,
  listProfiles,
} from "@distilled.cloud/namespacelabs/unstable/github_profile";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: NamespaceLabs.providers() });

const profileTag = (kind: string, stage: string) =>
  `alchemy-it-${kind}-${stage}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .slice(0, 63)
    .replace(/-+$/, "");

const liveByTag = (tag: string) =>
  listProfiles({}).pipe(
    Effect.map((response) => response.profiles.find((profile) => profile.spec?.tag === tag)),
  );

const allNoop = (plan: { resources: Record<string, { action: string }> }) =>
  Object.values(plan.resources).every((node) => node.action === "noop");

const profile = (tag: string, description: string) =>
  Effect.gen(function* () {
    const created = yield* NamespaceLabs.RunnerProfile("Profile", {
      tag,
      description,
      os: "ubuntu-24.04",
      shape: { virtualCpu: 2, memoryMegabytes: 4096, machineArch: "amd64", os: "linux" },
      builderMode: "USE_REMOTE_BUILDER",
      cacheVolumes: [{ volumeSizeGb: 20, bundledGitMirror: true, allowCommitFromBranch: ["main"] }],
    });
    return {
      profileId: created.profileId,
      runsOn: created.runsOn,
      description: created.description,
      version: created.version,
    };
  });

describe.sequential(
  "NamespaceLabs.RunnerProfile",
  { tags: ["live", "provider:namespacelabs"] },
  () => {
    test.provider(
      "creates a runner profile, updates it in place, plans noop and deletes it",
      (stack) =>
        Effect.gen(function* () {
          const tag = profileTag("linux", stack.stage);
          yield* stack.destroy();

          const v1 = yield* stack.deploy(profile(tag, "alchemy integration test"));
          expect(v1.profileId).toMatch(/^ghpf_/);
          expect(v1.runsOn).toBe(`namespace-profile-${tag}`);
          const live = yield* liveByTag(tag);
          expect(live?.profileId).toBe(v1.profileId);
          expect(live?.spec?.builderMode).toBe("USE_REMOTE_BUILDER");
          expect(live?.spec?.cacheVolumeSettings?.[0]?.volumeSizeGb).toBe(20);

          expect(allNoop(yield* stack.plan(profile(tag, "alchemy integration test")))).toBe(true);

          const v2 = yield* stack.deploy(profile(tag, "alchemy integration test, updated"));
          expect(v2.profileId).toBe(v1.profileId);
          expect(v2.description).toBe("alchemy integration test, updated");
          expect(Number(v2.version)).toBeGreaterThan(Number(v1.version));
          expect((yield* liveByTag(tag))?.spec?.description).toBe(
            "alchemy integration test, updated",
          );

          yield* stack.destroy();
          expect(yield* liveByTag(tag)).toBeUndefined();
        }),
      { timeout: 30_000 },
    );

    test.provider(
      "destroys a runner profile that was already deleted out of band",
      (stack) =>
        Effect.gen(function* () {
          const tag = profileTag("gone", stack.stage);
          yield* stack.destroy();

          const created = yield* stack.deploy(profile(tag, "alchemy integration test"));
          yield* deleteProfile({ profileId: created.profileId });
          expect(yield* liveByTag(tag)).toBeUndefined();

          yield* stack.destroy();
          expect(yield* liveByTag(tag)).toBeUndefined();
        }),
      { timeout: 30_000 },
    );
    test.provider(
      "recreates a runner profile deleted out of band when a later deploy changes it",
      (stack) =>
        Effect.gen(function* () {
          const tag = profileTag("recreated", stack.stage);
          yield* stack.destroy();

          const created = yield* stack.deploy(profile(tag, "alchemy integration test"));
          yield* deleteProfile({ profileId: created.profileId });
          expect(yield* liveByTag(tag)).toBeUndefined();

          const recreated = yield* stack.deploy(
            profile(tag, "alchemy integration test, recreated"),
          );
          expect(recreated.profileId).not.toBe(created.profileId);
          const live = yield* liveByTag(tag);
          expect(live?.profileId).toBe(recreated.profileId);
          expect(live?.spec?.description).toBe("alchemy integration test, recreated");

          yield* stack.destroy();
          expect(yield* liveByTag(tag)).toBeUndefined();
        }),
      { timeout: 30_000 },
    );
  },
);
