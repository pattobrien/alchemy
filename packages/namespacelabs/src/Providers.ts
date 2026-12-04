import { Retry as NamespaceLabsRetry } from "@distilled.cloud/namespacelabs/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { NamespaceLabsAuth } from "./AuthProvider.ts";
import { Builder, BuilderProvider } from "./Builder.ts";
import { fromAuthProvider } from "./Credentials.ts";
import { Devbox, DevboxProvider } from "./Devbox.ts";
import { DevboxBlueprint, DevboxBlueprintProvider } from "./DevboxBlueprint.ts";
import { DevboxBindingOwner, DevboxBindingOwnerProvider } from "./internal/DevboxOwner.ts";
import { RevokableToken, RevokableTokenProvider } from "./RevokableToken.ts";
import { RunnerProfile, RunnerProfileProvider } from "./RunnerProfile.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("NamespaceLabs") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Namespace providers and credentials. Wires up the RunnerProfile,
 * DevboxBlueprint, Devbox and Builder resources and registers the Namespace
 * AuthProvider so `alchemy profile edit` can configure it. Credentials come
 * from `NSC_TOKEN` (and `NSC_REGION`) or from the selected profile.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      RunnerProfile,
      DevboxBlueprint,
      Devbox,
      Builder,
      RevokableToken,
      DevboxBindingOwner,
    ]),
  ).pipe(
    Layer.provide([
      RunnerProfileProvider(),
      DevboxBlueprintProvider(),
      DevboxProvider(),
      BuilderProvider(),
      RevokableTokenProvider(),
      DevboxBindingOwnerProvider(),
    ]),
    Layer.provideMerge(Layer.succeed(NamespaceLabsRetry, DeployRetry.policy)),
    Layer.provideMerge(fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(NamespaceLabsAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
