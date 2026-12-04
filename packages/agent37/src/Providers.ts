import { Retry as Agent37Retry } from "@distilled.cloud/agent37/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { Agent37Auth } from "./AuthProvider.ts";
import { fromAuthProvider } from "./Credentials.ts";
import { Sandbox, SandboxProvider } from "./Sandbox.ts";
import { Template, TemplateProvider } from "./Template.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Agent37") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Agent37 providers and credentials. Registers the Agent37 AuthProvider so
 * `alchemy profile edit` can configure it. Credentials come from
 * `AGENT37_API_KEY` (and `AGENT37_API_BASE_URL`) or from the selected profile.
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([Sandbox, Template])).pipe(
    Layer.provide([SandboxProvider(), TemplateProvider()]),
    Layer.provideMerge(Layer.succeed(Agent37Retry, DeployRetry.policy)),
    Layer.provideMerge(fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(Agent37Auth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
