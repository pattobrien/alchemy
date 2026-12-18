import { ConfigError } from "@distilled.cloud/core/errors";
import { check, Credentials } from "@distilled.cloud/executor/Credentials";
import { lazyCredentials, orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { EXECUTOR_AUTH_PROVIDER_NAME, type ExecutorResolvedCredentials } from "./AuthProvider.ts";

export { Credentials, CredentialsFromEnv, fromApiKey } from "@distilled.cloud/executor/Credentials";

/**
 * The Executor credentials the Alchemy AuthProvider resolved. A resource that
 * takes an `executor` instance reads its API key here and the URL and headers
 * from the instance.
 */
export class Access extends Context.Service<Access, Effect.Effect<ExecutorResolvedCredentials>>()(
  "Executor.Access",
) {}

/**
 * Build `Access` and `Credentials` layers that resolve Executor credentials
 * via the Alchemy AuthProvider: the environment when `EXECUTOR_API_KEY` is
 * set, otherwise the selected profile. `Credentials` is the instance the
 * credentials name, and fails when they name none.
 */
export const fromAuthProvider = () =>
  Layer.effectContext(
    lazyCredentials<ExecutorResolvedCredentials, ConfigError>()(
      EXECUTOR_AUTH_PROVIDER_NAME,
      (creds) => creds,
    ).pipe(
      Effect.map((resolve) =>
        Context.make(
          Access,
          resolve.pipe(orDieCredentialsUnavailable(EXECUTOR_AUTH_PROVIDER_NAME)),
        ).pipe(
          Context.add(
            Credentials,
            resolve.pipe(
              Effect.flatMap((creds) =>
                creds.url === undefined
                  ? Effect.fail(
                      new ConfigError({
                        message:
                          "the credentials name no instance. Set EXECUTOR_URL, or pass an `executor` instance to the resource.",
                      }),
                    )
                  : check({ apiKey: creds.apiKey, apiBaseUrl: creds.url, headers: creds.headers }),
              ),
              orDieCredentialsUnavailable(EXECUTOR_AUTH_PROVIDER_NAME),
            ),
          ),
        ),
      ),
    ),
  );
