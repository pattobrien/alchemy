import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { Account, AccountProvider } from "./Account.ts";
import { AppProvider, AppResource } from "./AppResource.ts";
import { ExecutorAuth } from "./AuthProvider.ts";
import { CatalogApp, CatalogAppProvider } from "./CatalogApp.ts";
import * as Credentials from "./Credentials.ts";
import { Instance, InstanceProvider } from "./Instance.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Executor") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Executor providers and credentials. Wires up the Instance, App, CatalogApp
 * and Account resources and registers the Executor AuthProvider so `alchemy
 * profile edit` can configure it.
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([Instance, AppResource, CatalogApp, Account])).pipe(
    Layer.provide(
      Layer.mergeAll(InstanceProvider(), AppProvider(), CatalogAppProvider(), AccountProvider()),
    ),
    Layer.provideMerge(Credentials.fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(ExecutorAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
