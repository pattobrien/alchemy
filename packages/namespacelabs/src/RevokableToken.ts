import * as iamToken from "@distilled.cloud/namespacelabs/unstable/iam_token";
import { isResolved } from "alchemy/Diff";
import { isExpr } from "alchemy/Output";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import type { ScopedPlanStatusSession } from "alchemy/Report";
import { Resource } from "alchemy/Resource";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import type { Providers } from "./Providers.ts";

/**
 * Actions per resource type, from https://namespace.so/docs/security/permissions.
 * Revokable tokens accept a subset; Namespace refuses the rest with
 * `PermissionNotGrantable` (`devbox:stop`, for one, is never grantable).
 */
export interface GrantActions {
  artifact: "create" | "expire" | "list" | "resolve";
  "bazel/cache": "ensure";
  "bazel/execution": "ensure" | "get";
  builder: "access" | "ensure";
  "cache/gradle": "ensure" | "read" | "write";
  "cache/httpcache": "ensure" | "read" | "write";
  "cache/turborepo": "delete" | "list" | "read" | "report" | "write";
  "code/repository": "read";
  containerregistry: "configure";
  "containerregistry/domain": "pull";
  "containerregistry/image": "delete" | "get" | "list" | "update";
  "containerregistry/repository": "delete" | "list" | "pull" | "share" | "unshare";
  "containerregistry/tags": "list";
  devbox: "activate" | "create" | "expire" | "fetch" | "list" | "update";
  "devbox/blueprint": "create" | "expire" | "fetch" | "list" | "update";
  "devbox/image": "expire" | "fetch" | "list" | "wire";
  "github/runner-profile": "create" | "delete" | "get" | "list" | "update";
  ingress: "access";
  instance:
    | "create"
    | "destroy"
    | "dial_host"
    | "exec"
    | "get"
    | "list"
    | "refresh"
    | "release"
    | "resume"
    | "ssh"
    | "suspend"
    | "wait";
  "instance/ingress": "list" | "register";
  "instance/notification": "list";
  "instance/o11y/egress": "list";
  "instance/o11y/logs": "get";
  "instance/o11y/metrics": "get";
  "instance/o11y/oom": "list";
  "network/fabric/segment": "attach";
  tenant: "get";
  "tenant/builder_config": "get" | "update";
  "tenant/policies": "get";
  "tenant/usage": "get";
  "testing/test/logs": "stream";
  "testing/test/result": "list" | "push";
  "testing/test/run": "complete" | "create" | "get" | "list";
  "token/revokable": "create" | "list" | "refresh" | "revoke";
  "vault/object": "create" | "delete" | "describe" | "list" | "reveal" | "update";
  volume: "get" | "list";
  "volume/persistent": "describe" | "destroy" | "list";
}

export type GrantResourceType = keyof GrantActions;

/**
 * Actions on one resource type. `resourceId` narrows the grant to one
 * resource: an instance id, a devbox name (not its id), or `*` for all.
 */
export type Grant = {
  [T in GrantResourceType]: {
    resourceType: T;
    actions: GrantActions[T][];
    /** @default "*" */
    resourceId?: string;
  };
}[GrantResourceType];

/** A grant as Namespace reports it. */
export interface GrantedPermission {
  resourceType: string;
  resourceId: string;
  actions: string[];
}

export interface RevokableTokenProps {
  /**
   * What the token may do. Namespace can't edit a token, so changing them
   * replaces it.
   */
  grants: Grant[];
  /**
   * Shown next to the token in Namespace. Changing it replaces the token.
   */
  description?: string;
  /**
   * How long the token is valid when it is created or extended, more than
   * zero and at most 365 days. A deploy that finds less than half of it left
   * extends the token in place; the secret stays the same. Shortening it
   * replaces the token.
   * @default "365 days"
   */
  lifetime?: Duration.Input;
}

export interface RevokableTokenAttributes {
  /** Token id, prefixed `tok_`. */
  tokenId: string;
  /** Token name, unique in the tenant forever: Namespace never reuses a revoked token's name. */
  name: string;
  /** The tenant the token acts on. */
  tenantId: string;
  description: string;
  /** Grants as Namespace holds them. */
  grants: GrantedPermission[];
  /** When the token stops working, as an ISO 8601 timestamp in milliseconds. */
  expiresAt: string | undefined;
  /** When the token was created, as an ISO 8601 timestamp in milliseconds. */
  createdAt: string | undefined;
  /**
   * The bearer token, prefixed `nsrt_`. Namespace returns it only at
   * creation, so alchemy keeps it in state.
   */
  value: Redacted.Redacted<string>;
}

export interface RevokableToken extends Resource<
  "NamespaceLabs.RevokableToken",
  RevokableTokenProps,
  RevokableTokenAttributes,
  never,
  Providers
> {}

/**
 * A Namespace revokable token with a fixed set of grants, for a host that
 * calls the Namespace API and has no identity Namespace trusts (a
 * Cloudflare Worker, a Lambda outside Namespace).
 *
 * Namespace caps a token's life at one year. Each deploy that finds less
 * than half of `lifetime` left extends it in place, so a host redeployed
 * at least every `lifetime / 2` never loses access. A token that has
 * expired or was revoked outside Alchemy is replaced on the next deploy,
 * with a new secret. Destroying the resource revokes the token.
 *
 * ### Creating a Token
 * **Example:** A token that can list and fetch devboxes
 * ```typescript
 * const token = yield* NamespaceLabs.RevokableToken("Reader", {
 *   grants: [{ resourceType: "devbox", actions: ["list", "fetch"] }],
 * });
 * ```
 *
 * **Example:** A token for one devbox, renewed monthly
 * ```typescript
 * const token = yield* NamespaceLabs.RevokableToken("Agent", {
 *   grants: [{ resourceType: "devbox", resourceId: "agent-box", actions: ["fetch", "activate"] }],
 *   lifetime: "60 days",
 * });
 * ```
 *
 * ### Calling Namespace with It
 * **Example:** List devboxes as the token
 * ```typescript
 * const devboxes = yield* privateDevbox
 *   .list({})
 *   .pipe(Effect.provide(NamespaceLabs.fromToken(token.value)));
 * ```
 *
 * @resource
 * @product NamespaceLabs
 */
export const RevokableToken = Resource<RevokableToken>("NamespaceLabs.RevokableToken");

/** `lifetime` is not a duration between zero and Namespace's one-year cap. */
export class RevokableTokenLifetimeOutOfRange extends Data.TaggedError(
  "NamespaceLabs.RevokableTokenLifetimeOutOfRange",
)<{
  readonly lifetime: string;
}> {
  override get message() {
    return `A revokable token's lifetime must be more than zero and at most 365 days, got ${this.lifetime}`;
  }
}

/** Namespace created or refreshed a token but returned no token or bearer token for it. */
export class RevokableTokenNotReturned extends Data.TaggedError(
  "NamespaceLabs.RevokableTokenNotReturned",
)<{
  readonly tokenName: string;
}> {
  override get message() {
    return `Namespace returned no token or bearer token for the revokable token ${this.tokenName}`;
  }
}

/**
 * Reconcile was asked to keep a token whose grants or description differ
 * from the desired ones. Namespace cannot change either on a token, so the
 * plan should have replaced it.
 */
export class RevokableTokenImmutable extends Data.TaggedError(
  "NamespaceLabs.RevokableTokenImmutable",
)<{
  readonly tokenName: string;
}> {
  override get message() {
    return `The revokable token ${this.tokenName} holds other grants or another description than desired; Namespace cannot change them, so it must be replaced`;
  }
}

/**
 * The token Alchemy holds expired or was revoked between plan and apply. An
 * update cannot swap it for a new one; the next deploy replaces it.
 */
export class RevokableTokenGone extends Data.TaggedError("NamespaceLabs.RevokableTokenGone")<{
  readonly tokenName: string;
}> {
  override get message() {
    return `The revokable token ${this.tokenName} is no longer active; deploy again to replace it`;
  }
}

const DEFAULT_LIFETIME: Duration.Input = "365 days";
const MAX_LIFETIME = Duration.days(365);

const lifetimeOf = (props: RevokableTokenProps) =>
  Duration.fromInput(props.lifetime ?? DEFAULT_LIFETIME).pipe(
    Option.filter(
      (lifetime) =>
        Duration.isGreaterThan(lifetime, Duration.zero) &&
        !Duration.isGreaterThan(lifetime, MAX_LIFETIME),
    ),
  );

const validLifetime = (props: RevokableTokenProps) =>
  Effect.fromOption(lifetimeOf(props)).pipe(
    Effect.mapError(
      () => new RevokableTokenLifetimeOutOfRange({ lifetime: JSON.stringify(props.lifetime) }),
    ),
  );

const lifetimeMillis = (props: RevokableTokenProps) =>
  lifetimeOf(props).pipe(Option.map(Duration.toMillis), Option.getOrUndefined);

const toPermission = (grant: Grant): GrantedPermission => ({
  resourceType: grant.resourceType,
  resourceId: grant.resourceId || "*",
  actions: [...grant.actions],
});

const observedGrants = (token: iamToken.RevokableToken): GrantedPermission[] =>
  token.permissions.flatMap(({ resourceType, resourceId, actions }) =>
    resourceType === undefined || actions === undefined
      ? []
      : [{ resourceType, resourceId: resourceId || "*", actions: [...actions] }],
  );

const grantKeys = (grants: readonly GrantedPermission[]) =>
  [
    ...new Set(
      grants.flatMap((grant) =>
        grant.actions.map((action) => `${grant.resourceType} ${grant.resourceId} ${action}`),
      ),
    ),
  ].sort();

const sameGrants = (a: readonly GrantedPermission[], b: readonly GrantedPermission[]) => {
  const left = grantKeys(a);
  const right = grantKeys(b);
  return left.length === right.length && left.every((key, i) => key === right[i]);
};

const identityUnresolved = (news: unknown) =>
  typeof news !== "object" ||
  news === null ||
  isExpr(news) ||
  Effect.isEffect(news) ||
  !isResolved(Reflect.get(news, "grants")) ||
  !isResolved(Reflect.get(news, "description"));

const sameDescription = (desired: string | undefined, observed: string) =>
  desired === undefined ? observed === "" : desired === observed;

const remainingMillis = (expiresAt: string | undefined, now: number) =>
  expiresAt === undefined
    ? undefined
    : Option.map(DateTime.make(expiresAt), (expiry) => DateTime.toEpochMillis(expiry) - now).pipe(
        Option.getOrUndefined,
      );

const isActive = (token: iamToken.RevokableToken) => token.state === "ACTIVE";

const physicalName = (id: string) => createPhysicalName({ id, maxLength: 63, lowercase: true });

const inFamily = (base: string) => (token: iamToken.RevokableToken) =>
  token.name === base ||
  (token.name.startsWith(`${base}-`) && /^\d+$/.test(token.name.slice(base.length + 1)));

const freeName = (base: string, tokens: readonly iamToken.RevokableToken[]) => {
  const taken = new Set(tokens.map((token) => token.name));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
};

const listTokens = (includeRevoked: boolean) =>
  Stream.runCollect(iamToken.listRevokableTokens.items({ includeRevoked }));

const activeToken = (tokenId: string) =>
  listTokens(false).pipe(
    Effect.map((tokens) => tokens.find((token) => token.tokenId === tokenId && isActive(token))),
  );

const revoke = (tokenId: string) =>
  iamToken.revokeRevokableToken({ tokenId }).pipe(
    Effect.asVoid,
    Effect.catchTag("RevokableTokenNotFound", () => Effect.void),
  );

const canonicalTime = (iso: string | undefined) =>
  iso === undefined
    ? undefined
    : DateTime.make(iso).pipe(Option.map(DateTime.formatIso), Option.getOrUndefined);

const toAttributes = (
  token: iamToken.RevokableToken,
  value: Redacted.Redacted<string>,
  grants: GrantedPermission[],
): RevokableTokenAttributes => ({
  tokenId: token.tokenId,
  name: token.name,
  tenantId: token.tenantId,
  description: token.description,
  grants,
  expiresAt: canonicalTime(token.expiresAt),
  createdAt: canonicalTime(token.createdAt),
  value,
});

interface HeldToken {
  token: iamToken.RevokableToken;
  value: Redacted.Redacted<string>;
  grants: GrantedPermission[];
}

const mint = Effect.fn(function* ({
  base,
  tokens,
  description,
  grants,
  lifetime,
  session,
}: {
  base: string;
  tokens: readonly iamToken.RevokableToken[];
  description: string | undefined;
  grants: GrantedPermission[];
  lifetime: Duration.Duration;
  session: ScopedPlanStatusSession;
}) {
  for (const stale of tokens.filter((token) => isActive(token) && inFamily(base)(token))) {
    yield* session.note(`Revoking Namespace token ${stale.name} whose secret is lost...`);
    yield* revoke(stale.tokenId);
  }
  const name = freeName(base, tokens);
  const now = yield* DateTime.now;
  const created = yield* iamToken.createRevokableToken({
    name,
    description,
    expiresAt: now.pipe(DateTime.addDuration(lifetime), DateTime.formatIso),
    scope: "TENANT_SCOPE",
    access: { grants },
  });
  const value = Redacted.isRedacted(created.bearerToken)
    ? created.bearerToken
    : Redacted.make(created.bearerToken);
  if (created.token === undefined || Redacted.value(value) === "") {
    return yield* new RevokableTokenNotReturned({ tokenName: name });
  }
  return { token: created.token, value, grants } satisfies HeldToken;
});

const extend = Effect.fn(function* (held: HeldToken, lifetime: Duration.Duration) {
  const remaining = remainingMillis(held.token.expiresAt, yield* Clock.currentTimeMillis);
  if (remaining === undefined || remaining >= Duration.toMillis(lifetime) / 2) return held;
  const refreshed = yield* iamToken
    .refreshRevokableToken({
      tokenId: held.token.tokenId,
      minimumDuration: `${Math.ceil(Duration.toSeconds(lifetime))}s`,
    })
    .pipe(
      Effect.catchTag(["RevokableTokenExpired", "RevokableTokenNotFound"], () =>
        Effect.fail(new RevokableTokenGone({ tokenName: held.token.name })),
      ),
    );
  if (refreshed.token === undefined) {
    return yield* new RevokableTokenNotReturned({ tokenName: held.token.name });
  }
  return { ...held, token: refreshed.token } satisfies HeldToken;
});

export const RevokableTokenProvider = () =>
  Provider.succeed(RevokableToken, {
    stables: ["tokenId", "name", "tenantId", "description", "grants", "createdAt", "value"],

    nuke: { skip: true },

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) {
        return identityUnresolved(news) ? ({ action: "replace" } as const) : undefined;
      }
      const lifetime = Duration.toMillis(yield* validLifetime(news));
      if (
        !sameGrants(output.grants, news.grants.map(toPermission)) ||
        !sameDescription(news.description, output.description)
      ) {
        return { action: "replace" } as const;
      }
      const remaining = remainingMillis(output.expiresAt, yield* Clock.currentTimeMillis);
      if (remaining !== undefined && remaining <= 0) return { action: "replace" } as const;
      if ((yield* activeToken(output.tokenId)) === undefined) {
        return { action: "replace" } as const;
      }
      if (remaining === undefined) return undefined;
      if (olds !== undefined && lifetimeMillis(olds) !== lifetime && remaining > lifetime) {
        return { action: "replace" } as const;
      }
      if (remaining < lifetime / 2) return { action: "update" } as const;
      return undefined;
    }),

    read: Effect.fn(function* ({ output }) {
      if (output === undefined) return undefined;
      const held = yield* activeToken(output.tokenId);
      return held === undefined
        ? undefined
        : toAttributes(held, output.value, observedGrants(held));
    }),

    reconcile: Effect.fn(function* ({ id, news, output, session }) {
      const lifetime = yield* validLifetime(news);
      const grants = news.grants.map(toPermission);
      const base = yield* physicalName(id);
      const tokens = yield* listTokens(true);

      const observed =
        output === undefined
          ? undefined
          : tokens.find((token) => token.tokenId === output.tokenId && isActive(token));
      const held: HeldToken =
        observed !== undefined && output !== undefined
          ? { token: observed, value: output.value, grants: observedGrants(observed) }
          : output !== undefined
            ? yield* new RevokableTokenGone({ tokenName: output.name })
            : yield* mint({
                base,
                tokens,
                description: news.description,
                grants,
                lifetime,
                session,
              });

      if (
        !sameGrants(held.grants, grants) ||
        !sameDescription(news.description, held.token.description)
      ) {
        return yield* new RevokableTokenImmutable({ tokenName: held.token.name });
      }

      const current = yield* extend(held, lifetime);
      return toAttributes(current.token, current.value, current.grants);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* revoke(output.tokenId);
    }),
  });
