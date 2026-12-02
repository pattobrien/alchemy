import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { App, AppProvider } from "./App.ts";
import { ExecutorAuth } from "./AuthProvider.ts";
import { CatalogApp, CatalogAppProvider } from "./CatalogApp.ts";
import * as Credentials from "./Credentials.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Executor") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Executor providers and credentials. Wires up the App and CatalogApp
 * resources and registers the Executor AuthProvider so `alchemy profile edit`
 * can configure it.
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([App, CatalogApp])).pipe(
    Layer.provide(Layer.mergeAll(AppProvider(), CatalogAppProvider())),
    Layer.provideMerge(Credentials.fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(ExecutorAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
