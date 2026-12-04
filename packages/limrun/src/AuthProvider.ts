import { DEFAULT_BASE_URL, DEFAULT_STS_BASE_URL } from "@distilled.cloud/limrun/Credentials";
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

/**
 * Canonical name registered in the AuthProviders registry. Use this key to
 * look up the Limrun AuthProvider from inside provider Layers.
 */
export const LIMRUN_AUTH_PROVIDER_NAME = "Limrun";

export type LimrunAuthConfig = StoredAuthConfig;

/** Resolved Limrun credentials: an API key and the two Limrun endpoints. */
export interface LimrunResolvedCredentials {
  apiKey: Redacted.Redacted<string>;
  baseUrl: string;
  stsBaseUrl: string;
  source: { type: LimrunAuthConfig["method"] | "env"; details?: string };
}

const readEnvironment = Effect.gen(function* () {
  const apiKey = yield* getEnvRedacted("LIM_API_KEY");
  if (!apiKey) {
    return yield* AuthError.make({
      message: "Limrun CI credentials not found. Set LIM_API_KEY.",
    });
  }
  const baseUrl = yield* getEnv("LIMRUN_BASE_URL");
  const stsBaseUrl = yield* getEnv("LIMRUN_STS_BASE_URL");
  return {
    apiKey,
    baseUrl: baseUrl ?? DEFAULT_BASE_URL,
    stsBaseUrl: stsBaseUrl ?? DEFAULT_STS_BASE_URL,
    source: { type: "env" as const },
  };
});

const limrunAuth = makeStoredAuthProvider<LimrunResolvedCredentials>({
  provider: LIMRUN_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "apiKey",
      label: "Limrun API Key",
      secret: true,
    },
    {
      name: "baseUrl",
      label: "Limrun API Base URL",
      optional: true,
      placeholder: DEFAULT_BASE_URL,
    },
    {
      name: "stsBaseUrl",
      label: "Limrun Token Service Base URL",
      optional: true,
      placeholder: DEFAULT_STS_BASE_URL,
    },
  ],
  toResolved: (values, source) => ({
    apiKey: storedSecret(values.apiKey) ?? Redacted.make(""),
    baseUrl: storedValueText(values.baseUrl) ?? DEFAULT_BASE_URL,
    stsBaseUrl: storedValueText(values.stsBaseUrl) ?? DEFAULT_STS_BASE_URL,
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: "LIM_API_KEY",
      required: true,
      secret: true,
      description: "Limrun API key.",
    },
    {
      name: "LIMRUN_BASE_URL",
      required: false,
      description: "Control-plane API base URL.",
    },
    {
      name: "LIMRUN_STS_BASE_URL",
      required: false,
      description: "Token service base URL.",
    },
  ],
});

/**
 * Layer that registers the Limrun {@link AuthProvider} into the
 * {@link AuthProviders} registry when built. Include this in the Limrun
 * `providers()` layer so the alchemy CLI can discover it.
 */
export const LimrunAuth = limrunAuth.layer;

/** Schema of Limrun's stored API key values. */
export const LimrunStoredCredentials = limrunAuth.storedSchema;
export type LimrunStoredCredentials = typeof LimrunStoredCredentials.Type;
