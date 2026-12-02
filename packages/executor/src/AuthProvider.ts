import { AuthError } from "alchemy/Auth/AuthProvider";
import { getEnv, getEnvRedacted } from "alchemy/Auth/Env";
import {
  makeStoredAuthProvider,
  storedSecret,
  storedValueText,
  type StoredAuthConfig,
} from "alchemy/Auth/StoredAuthProvider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export const EXECUTOR_AUTH_PROVIDER_NAME = "Executor";

export type ExecutorAuthConfig = StoredAuthConfig;

/**
 * Resolved Executor credentials: the instance URL, an organization API key,
 * and the extra headers every request carries (Cloudflare Access service
 * token headers when the instance sits behind Access).
 */
export interface ExecutorResolvedCredentials {
  readonly url: string;
  readonly apiKey: Redacted.Redacted<string>;
  readonly headers: Readonly<Record<string, Redacted.Redacted<string>>>;
  readonly source: { type: ExecutorAuthConfig["method"] | "env"; details?: string };
}

const accessHeaders = (
  clientId: Redacted.Redacted<string> | undefined,
  clientSecret: Redacted.Redacted<string> | undefined,
): Record<string, Redacted.Redacted<string>> => ({
  ...(clientId === undefined ? {} : { "CF-Access-Client-Id": clientId }),
  ...(clientSecret === undefined ? {} : { "CF-Access-Client-Secret": clientSecret }),
});

const readEnvironment = Effect.gen(function* () {
  const url = yield* getEnv("EXECUTOR_URL");
  const apiKey = yield* getEnvRedacted("EXECUTOR_API_KEY");
  if (url === undefined || apiKey === undefined) {
    return yield* AuthError.make({
      message: "Executor CI credentials not found. Set EXECUTOR_URL and EXECUTOR_API_KEY.",
    });
  }
  return {
    url,
    apiKey,
    headers: accessHeaders(
      yield* getEnvRedacted("EXECUTOR_CF_ACCESS_CLIENT_ID"),
      yield* getEnvRedacted("EXECUTOR_CF_ACCESS_CLIENT_SECRET"),
    ),
    source: { type: "env" as const },
  };
});

const executorAuth = makeStoredAuthProvider<ExecutorResolvedCredentials>({
  provider: EXECUTOR_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "url",
      label: "Executor URL",
      placeholder: "https://executor.example.com",
    },
    {
      name: "apiKey",
      label: "Executor API key",
      secret: true,
    },
    {
      name: "cfAccessClientId",
      label: "Cloudflare Access client id",
      secret: true,
      optional: true,
    },
    {
      name: "cfAccessClientSecret",
      label: "Cloudflare Access client secret",
      secret: true,
      optional: true,
    },
  ],
  toResolved: (values, source) => ({
    url: storedValueText(values.url) ?? "",
    apiKey: storedSecret(values.apiKey) ?? Redacted.make(""),
    headers: accessHeaders(
      storedSecret(values.cfAccessClientId),
      storedSecret(values.cfAccessClientSecret),
    ),
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: "EXECUTOR_URL",
      required: true,
      description: "Base URL of the Executor instance.",
    },
    {
      name: "EXECUTOR_API_KEY",
      required: true,
      secret: true,
      description: "API key created for an Executor organization.",
    },
    {
      name: "EXECUTOR_CF_ACCESS_CLIENT_ID",
      required: false,
      secret: true,
      description: "Cloudflare Access service token client id.",
    },
    {
      name: "EXECUTOR_CF_ACCESS_CLIENT_SECRET",
      required: false,
      secret: true,
      description: "Cloudflare Access service token client secret.",
    },
  ],
});

export const ExecutorAuth = executorAuth.layer;

export const ExecutorStoredCredentials = executorAuth.storedSchema;
export type ExecutorStoredCredentials = typeof ExecutorStoredCredentials.Type;
