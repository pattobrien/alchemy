import { GraphQLLive } from "@distilled.cloud/github/GraphQL";
import { Retry as GitHubRetry } from "@distilled.cloud/github/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import { ActionsPermissions, ActionsPermissionsProvider } from "./ActionsPermissions.ts";
import { App, AppProvider } from "./App.ts";
import { AppInstallation, AppInstallationProvider } from "./AppInstallation.ts";
import { type GitHubAuthOptions, makeGitHubAuth } from "./AuthProvider.ts";
import { BranchProtection, BranchProtectionProvider } from "./BranchProtection.ts";
import * as Browser from "./Browser.ts";
import { Collaborator, CollaboratorProvider } from "./Collaborator.ts";
import { Comment, CommentProvider } from "./Comment.ts";
import { CopilotCodeReview, CopilotCodeReviewProvider } from "./CopilotCodeReview.ts";
import * as Credentials from "./Credentials.ts";
import { DependabotSecret, DependabotSecretProvider } from "./DependabotSecret.ts";
import { DeployKey, DeployKeyProvider } from "./DeployKey.ts";
import { Environment, EnvironmentProvider } from "./Environment.ts";
import { Issue, IssueProvider } from "./Issue.ts";
import { Label, LabelProvider } from "./Label.ts";
import { Milestone, MilestoneProvider } from "./Milestone.ts";
import {
  OrganizationDependabotSecret,
  OrganizationDependabotSecretProvider,
} from "./OrganizationDependabotSecret.ts";
import {
  OrganizationMembership,
  OrganizationMembershipProvider,
} from "./OrganizationMembership.ts";
import { OrganizationRuleset, OrganizationRulesetProvider } from "./OrganizationRuleset.ts";
import { OrganizationSecret, OrganizationSecretProvider } from "./OrganizationSecret.ts";
import { OrganizationVariable, OrganizationVariableProvider } from "./OrganizationVariable.ts";
import { Pages, PagesProvider } from "./Pages.ts";
import { PersonalAccessToken, PersonalAccessTokenProvider } from "./PersonalAccessToken.ts";
import { PullRequest, PullRequestProvider } from "./PullRequest.ts";
import { Release, ReleaseProvider } from "./Release.ts";
import { Repository, RepositoryProvider } from "./Repository.ts";
import { Ruleset, RulesetProvider } from "./Ruleset.ts";
import { Secret, SecretProvider } from "./Secret.ts";
import { Team, TeamProvider } from "./Team.ts";
import { TeamAccess, TeamAccessProvider } from "./TeamAccess.ts";
import { TeamMembership, TeamMembershipProvider } from "./TeamMembership.ts";
import { Variable, VariableProvider } from "./Variable.ts";
import { Webhook, WebhookProvider } from "./Webhook.ts";
import { WikiPage, WikiPageProvider } from "./WikiPage.ts";

export { Credentials } from "./Credentials.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("GitHub") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

export interface ProvidersOptions extends GitHubAuthOptions {
  /**
   * A signed-in browser session for the steps GitHub only offers in its
   * web UI (registering, deleting and installing apps, repairing their
   * settings). `true` reads it from the environment
   * ({@link Browser.fromEnv}); an options object configures it directly
   * ({@link Browser.layer}). Without it those steps prompt a human.
   */
  browser?: Browser.GitHubBrowserOptions | true;
}

const browserSession = (
  browser: ProvidersOptions["browser"],
): Layer.Layer<never, never, FileSystem.FileSystem | Path.Path> =>
  browser === undefined
    ? Layer.empty
    : browser === true
      ? Browser.fromEnv()
      : Browser.layer(browser);

/**
 * GitHub resource providers and the GitHub AuthProvider discovered by the CLI.
 *
 * Pass `baseUrl` to pin every GitHub resource to a GitHub Enterprise host
 * without relying on the auth provider's configuration:
 *
 * ```typescript
 * providers: GitHub.providers({ baseUrl: "github.example.com" })
 * ```
 *
 * The auth provider receives the same value, so the configure flow skips the
 * host prompt and authenticates against the pinned host (`gh auth token
 * --hostname`, enterprise token env vars). Individual resources can still
 * override the host per-resource via their own `baseUrl` prop.
 *
 * Pass `browser` to let `GitHub.App` and `GitHub.AppInstallation` drive the
 * steps GitHub has no API for in a signed-in browser session instead of
 * prompting a human (sign in once with `alchemy provider github
 * browser-login`):
 *
 * ```typescript
 * providers: GitHub.providers({ browser: true })
 * ```
 *
 * The session is merged into the providers layer, so every lifecycle
 * operation of the stack sees it. A stack that builds the GitHub providers
 * some other way can provide {@link Browser.layer} on its own.
 */
export const providers = (options?: ProvidersOptions) =>
  Layer.effect(
    Providers,
    Provider.collection([
      App,
      AppInstallation,
      ActionsPermissions,
      BranchProtection,
      Collaborator,
      Comment,
      DependabotSecret,
      DeployKey,
      Environment,
      Label,
      Milestone,
      OrganizationDependabotSecret,
      OrganizationSecret,
      OrganizationVariable,
      Issue,
      Pages,
      PersonalAccessToken,
      PullRequest,
      Release,
      Repository,
      Ruleset,
      OrganizationRuleset,
      CopilotCodeReview,
      Secret,
      Team,
      TeamAccess,
      TeamMembership,
      OrganizationMembership,
      Variable,
      Webhook,
      WikiPage,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        AppProvider(),
        AppInstallationProvider(),
        ActionsPermissionsProvider(),
        BranchProtectionProvider(),
        CollaboratorProvider(),
        CommentProvider(),
        DependabotSecretProvider(),
        DeployKeyProvider(),
        EnvironmentProvider(),
        LabelProvider(),
        MilestoneProvider(),
        OrganizationDependabotSecretProvider(),
        OrganizationSecretProvider(),
        OrganizationVariableProvider(),
        IssueProvider(),
        PagesProvider(),
        PersonalAccessTokenProvider(),
        PullRequestProvider(),
        ReleaseProvider(),
        RepositoryProvider(),
        RulesetProvider(),
        OrganizationRulesetProvider(),
        CopilotCodeReviewProvider(),
        SecretProvider(),
        TeamProvider(),
        TeamAccessProvider(),
        TeamMembershipProvider(),
        OrganizationMembershipProvider(),
        VariableProvider(),
        WebhookProvider(),
        WikiPageProvider(),
      ),
    ),
    Layer.provideMerge(GraphQLLive),
    Layer.provideMerge(Layer.succeed(GitHubRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.fromAuthProvider(options)),
    Layer.provideMerge(browserSession(options?.browser)),
    Layer.provideMerge(makeGitHubAuth(options)),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
