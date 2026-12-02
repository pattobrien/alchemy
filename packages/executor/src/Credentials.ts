import type { ConfigError } from "@distilled.cloud/core/errors";
import { Credentials, normalizeBaseUrl } from "@distilled.cloud/executor/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Layer from "effect/Layer";
import { EXECUTOR_AUTH_PROVIDER_NAME, type ExecutorResolvedCredentials } from "./AuthProvider.ts";

export { Credentials, CredentialsFromEnv, fromApiKey } from "@distilled.cloud/executor/Credentials";

/**
 * Build a `Credentials` layer that resolves Executor credentials via the
 * Alchemy AuthProvider: the environment when `EXECUTOR_URL` and
 * `EXECUTOR_API_KEY` are set, otherwise the selected profile.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    lazyCredentials<ExecutorResolvedCredentials, ConfigError>()(
      EXECUTOR_AUTH_PROVIDER_NAME,
      (creds) => ({
        apiKey: creds.apiKey,
        apiBaseUrl: normalizeBaseUrl(creds.url),
        headers: creds.headers,
      }),
    ),
  );
