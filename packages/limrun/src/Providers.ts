import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { LimrunAuth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import { Sandbox, SandboxProvider } from "./Sandbox.ts";

/**
 * Service tag bundling all Limrun providers + auth + credentials. Use
 * `Limrun.providers()` to materialize the full layer.
 */
export class Providers extends Provider.ProviderCollection<Providers>()("Limrun") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Build the complete Limrun providers Layer: every Limrun resource, the
 * Limrun AuthProvider registration (so `alchemy profile edit` can configure
 * it), and credential resolution.
 *
 * @example
 * ```ts
 * Alchemy.Stack("App", { providers: Limrun.providers() }, ...)
 * ```
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([Sandbox])).pipe(
    Layer.provide(SandboxProvider()),
    Layer.provideMerge(Credentials.fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(LimrunAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
