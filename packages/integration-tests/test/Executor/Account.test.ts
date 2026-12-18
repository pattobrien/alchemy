import * as Executor from "@alchemy.run/executor";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ExecutorApi from "@distilled.cloud/executor";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import adoptable from "./fixtures/vault-adopt.app.ts";
import vault from "./fixtures/vault-token.app.ts";

const { test } = Test.make({ providers: Executor.providers() });

const organization = ExecutorApi.getContext({}).pipe(Effect.map((context) => context.organization));

const slotAccounts = (appId: string) =>
  Effect.gen(function* () {
    const org = yield* organization;
    const links = yield* ExecutorApi.listAppAccounts({ organization: org, app: appId });
    return links.filter((link) => link.requirement === "vault").map((link) => link.account);
  });

const exists = (accountId: string) =>
  Effect.gen(function* () {
    const org = yield* organization;
    return yield* ExecutorApi.getAccount({ organization: org, account: accountId }).pipe(
      Effect.as(true),
      Effect.catchTag(["AccountNotFound", "OrganizationForbidden"], () => Effect.succeed(false)),
    );
  });

const allNoop = (plan: { resources: Record<string, { action: string }> }) =>
  Object.values(plan.resources).every((node) => node.action === "noop");

const withToken = (declared: typeof vault, secret: string, label = "alchemy-it token") =>
  Effect.gen(function* () {
    const app = yield* declared;
    const account = yield* Executor.Account("VaultToken", {
      app,
      slot: "vault",
      method: "token",
      fields: { id: "alchemy-it", secret: Redacted.make(secret) },
      label,
    });
    return { app, account };
  });

test.provider(
  "fills an app's slot, skips an unchanged redeploy, enters a changed field, relabels it and removes the account",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(withToken(vault, "one"));
      const linked = yield* slotAccounts(first.app.appId);
      expect(linked.map((account) => account.id)).toEqual([first.account.accountId]);
      expect(linked[0]?.label).toBe("alchemy-it token");

      const plan = yield* stack.plan(withToken(vault, "one"));
      expect(allNoop(plan)).toBe(true);
      const unchanged = yield* stack.deploy(withToken(vault, "one"));
      expect(unchanged.account.accountId).toBe(first.account.accountId);

      const changePlan = yield* stack.plan(withToken(vault, "two"));
      expect(changePlan.resources.VaultToken?.action).toBe("update");
      const changed = yield* stack.deploy(withToken(vault, "two"));
      expect(changed.account.hash).not.toBe(first.account.hash);
      const relinked = yield* slotAccounts(first.app.appId);
      expect(relinked.map((account) => account.id)).toEqual([changed.account.accountId]);
      const settled = yield* stack.plan(withToken(vault, "two"));
      expect(allNoop(settled)).toBe(true);

      const relabelled = yield* stack.deploy(withToken(vault, "two", "alchemy-it renamed"));
      expect(relabelled.account.accountId).toBe(changed.account.accountId);
      expect(relabelled.account.hash).toBe(changed.account.hash);
      const [renamed] = yield* slotAccounts(first.app.appId);
      expect(renamed?.label).toBe("alchemy-it renamed");

      const without = yield* stack.deploy(vault);
      expect(without.appId).toBe(first.app.appId);
      const unlinked = yield* slotAccounts(first.app.appId);
      expect(unlinked).toEqual([]);
      const removedExists = yield* exists(changed.account.accountId);
      expect(removedExists).toBe(false);

      yield* stack.destroy();
    }),
  { tags: ["live"], timeout: 180_000 },
);

test.provider(
  "takes over an account already in the slot only when adoption is allowed",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const app = yield* stack.deploy(adoptable);
      const org = yield* organization;
      const connection = yield* ExecutorApi.connectAppAccount({
        organization: org,
        app: app.appId,
        requirement: "vault",
      });
      yield* ExecutorApi.submitAccount({
        organization: org,
        connection: connection.id,
        method: "token",
        label: "entered by hand",
        fields: { id: "by-hand", secret: "zero" },
      });

      const refused = yield* stack.deploy(withToken(adoptable, "one")).pipe(
        Effect.as(undefined),
        Effect.catchCause((cause) =>
          Effect.succeed(
            cause.reasons
              .filter(Cause.isFailReason)
              .map((reason) => reason.error)
              .find((error) => error instanceof OwnedBySomeoneElse),
          ),
        ),
      );
      expect(refused).toBeInstanceOf(OwnedBySomeoneElse);

      const adopted = yield* stack.deploy(
        Effect.gen(function* () {
          const declared = yield* adoptable;
          return yield* Executor.Account("VaultToken", {
            app: declared,
            slot: "vault",
            method: "token",
            fields: { id: "alchemy-it", secret: Redacted.make("one") },
          }).pipe(adopt(true));
        }),
      );
      const linked = yield* slotAccounts(app.appId);
      expect(linked.map((account) => account.id)).toEqual([adopted.accountId]);
      expect(linked[0]?.label).toBe("VaultToken");

      yield* stack.destroy();
    }),
  { tags: ["live"], timeout: 180_000 },
);
