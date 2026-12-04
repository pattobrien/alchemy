import { DEFAULT_API_BASE_URL } from "@distilled.cloud/agent37/Credentials";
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

export const AGENT37_AUTH_PROVIDER_NAME = "Agent37";
export const AGENT37_API_KEY_ENV = "AGENT37_API_KEY";
export const AGENT37_API_BASE_URL_ENV = "AGENT37_API_BASE_URL";

export type Agent37AuthConfig = StoredAuthConfig;

export type Agent37ResolvedCredentials = {
  readonly apiKey: Redacted.Redacted<string>;
  readonly apiBaseUrl: string;
  readonly source: { type: Agent37AuthConfig["method"] | "env"; details?: string };
};

const nonEmpty = (value: Redacted.Redacted<string> | undefined) =>
  value !== undefined && Redacted.value(value).length > 0 ? value : undefined;

const agent37Auth = makeStoredAuthProvider<Agent37ResolvedCredentials>({
  provider: AGENT37_AUTH_PROVIDER_NAME,
  fields: [
    { name: "apiKey", label: "Agent37 workspace API key", secret: true },
    {
      name: "apiBaseUrl",
      label: "Agent37 Sandbox API endpoint",
      optional: true,
      placeholder: DEFAULT_API_BASE_URL,
    },
  ],
  toResolved: (values) => ({
    apiKey: storedSecret(values.apiKey) ?? Redacted.make(""),
    apiBaseUrl: storedValueText(values.apiBaseUrl) || DEFAULT_API_BASE_URL,
    source: { type: "stored" },
  }),
  readEnvironment: Effect.all({
    apiKey: getEnvRedacted(AGENT37_API_KEY_ENV),
    apiBaseUrl: getEnv(AGENT37_API_BASE_URL_ENV),
  }).pipe(
    Effect.flatMap(({ apiKey, apiBaseUrl }) => {
      const present = nonEmpty(apiKey);
      return present === undefined
        ? AuthError.make({
            message: `Agent37 credentials are missing. Set ${AGENT37_API_KEY_ENV} to a workspace API key.`,
          })
        : Effect.succeed({
            apiKey: present,
            apiBaseUrl: apiBaseUrl || DEFAULT_API_BASE_URL,
            source: {
              type: "env" as const,
              details: apiBaseUrl
                ? `${AGENT37_API_KEY_ENV}, ${AGENT37_API_BASE_URL_ENV}`
                : AGENT37_API_KEY_ENV,
            },
          });
    }),
  ),
  environment: [
    {
      name: AGENT37_API_KEY_ENV,
      required: true,
      secret: true,
      description: "An Agent37 workspace API key (`sk_live_...`)",
    },
    { name: AGENT37_API_BASE_URL_ENV, required: false, secret: false },
  ],
});

/**
 * Layer that registers the Agent37 {@link AuthProvider} into the
 * {@link AuthProviders} registry.
 *
 * Auth is a workspace API key (`AGENT37_API_KEY`) and an optional Sandbox API
 * endpoint (`AGENT37_API_BASE_URL`).
 */
export const Agent37Auth = agent37Auth.layer;
