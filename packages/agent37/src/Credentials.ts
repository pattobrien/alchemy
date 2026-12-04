import {
  check,
  Credentials,
  DEFAULT_AGENT_BASE_URL,
  type Config,
} from "@distilled.cloud/agent37/Credentials";
import type { ConfigError } from "@distilled.cloud/core/errors";
import { lazyCredentials, orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AGENT37_AUTH_PROVIDER_NAME, type Agent37ResolvedCredentials } from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_AGENT_BASE_URL,
  DEFAULT_API_BASE_URL,
  fromApiKey,
} from "@distilled.cloud/agent37/Credentials";

/**
 * Build a `Credentials` layer that resolves Agent37 credentials via the
 * Alchemy AuthProvider: the environment when `AGENT37_API_KEY` is set,
 * otherwise the selected profile.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    lazyCredentials<Agent37ResolvedCredentials, ConfigError>()(
      AGENT37_AUTH_PROVIDER_NAME,
      ({ apiKey, apiBaseUrl }): Config => ({
        apiKey,
        apiBaseUrl,
        agentBaseUrl: DEFAULT_AGENT_BASE_URL,
      }),
    ).pipe(
      Effect.map((resolve) =>
        resolve.pipe(
          Effect.flatMap(check),
          orDieCredentialsUnavailable(AGENT37_AUTH_PROVIDER_NAME),
        ),
      ),
    ),
  );
