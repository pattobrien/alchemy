import { createHmac, randomBytes } from "node:crypto";
import * as Executor from "@distilled.cloud/executor";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { Input, InputProps } from "alchemy/Input";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import type {
  AccountSlots,
  AppRequirements,
  AuthMethodData,
  ManyAccounts,
  Provider as Slot,
} from "apps";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { App } from "./App.ts";
import { type InstanceAttributes, onTarget } from "./Instance.ts";
import { type Instance, isOn, makeInstances } from "./internal.ts";
import type { Providers } from "./Providers.ts";

type FieldValue = string | Redacted.Redacted<string>;

export interface AccountProps {
  /**
   * The instance the app is on, as `Executor.Instance` returns it.
   * @default the instance `Executor.on` names, else the one the Executor
   * credentials name with `EXECUTOR_URL`
   */
  executor?: InstanceAttributes;
  /** Id of the app whose slot the account fills. Changing it replaces the account. */
  app: string;
  /**
   * Name of the slot, as the app's `defineApp` declares it under
   * `app.accounts`. Changing it replaces the account.
   */
  slot: string;
  /** Name of the slot provider's `secrets` method the fields belong to. */
  method: string;
  /** A value for each of the method's fields. */
  fields: Record<string, FieldValue>;
  /**
   * Label Executor shows for the account.
   * @default the logical id
   */
  label?: string;
}

export interface AccountAttributes {
  /** Account id, `acc_…`. */
  accountId: string;
  /** Id of the app whose slot the account fills. */
  appId: string;
  /** Name of the slot. */
  slot: string;
  /** Origin of the instance the account is on. */
  url: string;
  /** Changes when the method or a field does. */
  hash: string;
  /** Keys `hash`, so the hash reveals no field. */
  salt: Redacted.Redacted<string>;
}

export type Account = Resource<
  "Executor.Account",
  AccountProps,
  AccountAttributes,
  never,
  Providers
>;

const AccountResource = Resource<Account>("Executor.Account");

const declareAccount = onTarget((id: string, props: InputProps<AccountProps>) =>
  AccountResource(id, props),
);

type AppSlots<Requirements extends AppRequirements> =
  NonNullable<Requirements["app"]> extends { readonly accounts: infer Slots extends AccountSlots }
    ? Slots
    : {};

type AuthOf<S> =
  S extends ManyAccounts<infer Auth> ? Auth : S extends Slot<infer Auth> ? Auth : never;

type SecretMethods<Auth> = {
  [Name in keyof Auth]: Auth[Name] extends { readonly _tag: "secrets" } ? Name : never;
}[keyof Auth] &
  string;

type FieldsOf<Method> = string extends keyof AuthMethodData<Method>
  ? Record<string, Input<FieldValue>>
  : { readonly [Name in keyof AuthMethodData<Method> & string]: Input<FieldValue> };

/**
 * An account that fills one of an app's own account slots: the credentials
 * every caller of the app uses, entered from code and not in Executor's
 * connect form. It covers `secrets` methods. An OAuth method needs a person to
 * sign in, and a `user` slot belongs to each caller.
 *
 * An account already linked to a slot that takes one is adopted only with
 * `--adopt` or `adopt(true)`, and then takes these fields.
 *
 * ### Filling an app's slot
 * **Example:** A Cloudflare Access service token
 * ```typescript
 * // everything.app.ts
 * export default Executor.App(
 *   "everything",
 *   { main: import.meta.url },
 *   defineApp({ app: { accounts: { access } } }, async ({ app }) => ({ tools })),
 * );
 * ```
 * ```typescript
 * const app = yield* everything;
 * const token = yield* Cloudflare.Access.ServiceToken("everything", { name: "everything" });
 * yield* Executor.Account("everything-access", {
 *   app,
 *   slot: "access",
 *   method: "serviceToken",
 *   fields: { clientId: token.clientId, clientSecret: token.clientSecret },
 * });
 * ```
 *
 * `slot`, `method` and the names in `fields` are checked against what the
 * app's `defineApp` declares. An app declared without its definition takes any
 * names, and Executor rejects a wrong one at deploy.
 *
 * ### Changing a field
 * Executor never returns a secret, so a changed field is found by a keyed
 * hash kept in state, and the fields are then entered again.
 *
 * @resource
 * @product Account
 */
export const Account = Object.assign(
  <
    Requirements extends AppRequirements,
    const Name extends keyof AppSlots<Requirements> & string,
    const Method extends SecretMethods<AuthOf<AppSlots<Requirements>[Name]>>,
  >(
    id: string,
    props: {
      /** The instance the app is on. Defaults as `AccountProps.executor` does. */
      executor?: Input<InstanceAttributes>;
      /** The app whose slot the account fills. */
      app: App<Requirements>;
      /** Name of the slot, from the app's `app.accounts`. */
      slot: Name;
      /** Name of the slot provider's `secrets` method. */
      method: Method;
      /** A value for each of the method's fields. */
      fields: FieldsOf<AuthOf<AppSlots<Requirements>[Name]>[Method]>;
      /** Label Executor shows for the account. Defaults to the logical id. */
      label?: Input<string>;
    },
  ) => declareAccount(id, { ...props, app: props.app.appId }),
  AccountResource,
);

const plain = (fields: AccountProps["fields"]) =>
  Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [
      name,
      Redacted.isRedacted(value) ? Redacted.value(value) : value,
    ]),
  );

const contentHash = (props: AccountProps, salt: Redacted.Redacted<string>) =>
  createHmac("sha256", Redacted.value(salt))
    .update(
      JSON.stringify({
        method: props.method,
        fields: Object.entries(plain(props.fields)).toSorted(([a], [b]) => a.localeCompare(b)),
      }),
    )
    .digest("hex");

export const AccountProvider = () =>
  Provider.effect(
    AccountResource,
    Effect.gen(function* () {
      const instances = yield* makeInstances;

      const linked = (instance: Instance, appId: string, slot: string) =>
        instance
          .run(Executor.listAppAccounts({ organization: instance.organization, app: appId }))
          .pipe(
            Effect.map((links) =>
              links.filter((link) => link.requirement === slot).map((link) => link.account),
            ),
            Effect.catchTag("AppNotFound", () => Effect.succeed([])),
          );

      const remove = Effect.fn(function* (
        instance: Instance,
        appId: string,
        slot: string,
        accountId: string,
      ) {
        const { organization, run } = instance;
        yield* run(
          Executor.unlinkAppAccount({
            organization,
            app: appId,
            requirement: slot,
            account: accountId,
          }),
        ).pipe(Effect.catchTag(["AccountNotFound", "AppNotFound"], () => Effect.void));
        yield* run(Executor.disconnectAccount({ organization, account: accountId })).pipe(
          Effect.catchTags({
            AccountNotFound: () => Effect.void,
            // Executor answers this for an account that is gone. The key still
            // reaching its organization tells that apart from a key it refuses.
            OrganizationForbidden: (forbidden) =>
              Effect.flatMap(run(Executor.getContext({})), (context) =>
                context.organization === organization ? Effect.void : Effect.fail(forbidden),
              ),
          }),
        );
      });

      return {
        stables: ["appId", "slot"],
        list: () => Effect.succeed([]),
        diff: Effect.fn(function* ({ id, news, output }) {
          if (!isResolved(news) || output === undefined) return undefined;
          const instance = yield* instances.of(news.executor);
          if (!isOn(output, instance) || news.app !== output.appId || news.slot !== output.slot) {
            return { action: "replace" } as const;
          }
          const accounts = yield* linked(instance, output.appId, output.slot);
          const account = accounts.find((linked) => linked.id === output.accountId);
          return account?.label === (news.label ?? id) &&
            contentHash(news, output.salt) === output.hash
            ? ({ action: "noop" } as const)
            : ({ action: "update" } as const);
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const instance = yield* instances.of(news.executor);
          const { organization, run } = instance;
          const label = news.label ?? id;
          const salt =
            output?.salt ??
            Redacted.make(yield* Effect.sync(() => randomBytes(32).toString("hex")));
          const hash = contentHash(news, salt);
          const attrs = (accountId: string): AccountAttributes => ({
            accountId,
            appId: news.app,
            slot: news.slot,
            url: instance.url,
            hash,
            salt,
          });

          const accounts = yield* linked(instance, news.app, news.slot);
          const observed =
            output !== undefined && isOn(output, instance)
              ? accounts.find((linked) => linked.id === output.accountId)
              : undefined;

          const entered =
            observed !== undefined && output?.hash === hash
              ? observed
              : yield* run(
                  Executor.connectAppAccount({
                    organization,
                    app: news.app,
                    requirement: news.slot,
                    account: observed?.id,
                  }),
                ).pipe(
                  Effect.flatMap((connection) =>
                    run(
                      Executor.submitAccount({
                        organization,
                        connection: connection.id,
                        method: news.method,
                        label,
                        fields: plain(news.fields),
                      }),
                    ),
                  ),
                );

          if (entered.label !== label) {
            yield* run(Executor.updateAccount({ organization, account: entered.id, label }));
          }
          if (observed !== undefined && observed.id !== entered.id) {
            yield* remove(instance, news.app, news.slot, observed.id);
          }
          return attrs(entered.id);
        }),
        delete: Effect.fn(function* ({ olds, output }) {
          const instance = yield* instances.of(olds.executor);
          yield* remove(instance, output.appId, output.slot, output.accountId);
        }),
        read: Effect.fn(function* ({ olds, output }) {
          if (olds === undefined) return undefined;
          const instance = yield* instances.of(olds.executor);
          const accounts = yield* linked(instance, olds.app, olds.slot);
          if (output !== undefined && isOn(output, instance)) {
            return accounts.some((linked) => linked.id === output.accountId) ? output : undefined;
          }
          const app = yield* instance.apps.byId(olds.app);
          const [existing] = accounts;
          return existing === undefined ||
            app?.requirements.accounts[olds.slot]?.cardinality !== "one"
            ? undefined
            : Unowned({
                accountId: existing.id,
                appId: olds.app,
                slot: olds.slot,
                url: instance.url,
                hash: "",
                salt: Redacted.make(""),
              });
        }),
      };
    }),
  );
