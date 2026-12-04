import { Credentials } from "@distilled.cloud/limrun/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { LIMRUN_AUTH_PROVIDER_NAME, type LimrunResolvedCredentials } from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_BASE_URL,
  DEFAULT_STS_BASE_URL,
  fromApiKey,
} from "@distilled.cloud/limrun/Credentials";

/**
 * Build Limrun `Credentials` that resolve through the Alchemy AuthProvider:
 * `LIM_API_KEY` (+ `LIMRUN_BASE_URL`, `LIMRUN_STS_BASE_URL`) when set,
 * otherwise the selected profile. Resolution is deferred until the first API
 * call, so building the provider layers never needs a profile.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    lazyCredentials<LimrunResolvedCredentials>()(LIMRUN_AUTH_PROVIDER_NAME, (creds) => ({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
      stsBaseUrl: creds.stsBaseUrl,
    })).pipe(Effect.map(Effect.orDie)),
  );
