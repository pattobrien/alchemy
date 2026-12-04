import type {
  ServiceSpec,
  WorkloadTokenSpec,
} from "@distilled.cloud/namespacelabs/unstable/private_devbox";
import { deepEqual } from "alchemy/Diff";
import type { ResourceBinding } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { DevboxBindingContract } from "../DevboxBlueprint.ts";

/** Two services with one name have different definitions. */
export class DevboxServiceConflict extends Data.TaggedError("NamespaceLabs.DevboxServiceConflict")<{
  readonly service: string;
}> {
  override get message() {
    return `Two definitions of the devbox service ${this.service} differ; a devbox runs one service per name`;
  }
}

/** A binding asks for a workload token level Alchemy cannot rank. */
export class DevboxWorkloadTokenUnknown extends Data.TaggedError(
  "NamespaceLabs.DevboxWorkloadTokenUnknown",
)<{
  readonly accessLevel: string;
}> {
  override get message() {
    return `A binding asks for the workload token level ${this.accessLevel}; Alchemy knows only ACCESS_LEVEL_RESTRICTED and ACCESS_LEVEL_PERMISSIVE`;
  }
}

export const accessLevelOf = (token: WorkloadTokenSpec | undefined) =>
  token?.accessLevel === undefined || token.accessLevel === "ACCESS_LEVEL_UNSPECIFIED"
    ? undefined
    : token.accessLevel;

export const covers = (desired: unknown, observed: unknown): boolean => {
  if (desired === undefined) return true;
  if (Array.isArray(desired)) {
    return (
      Array.isArray(observed) &&
      desired.length === observed.length &&
      desired.every((entry, i) => covers(entry, observed[i]))
    );
  }
  if (typeof desired === "object" && desired !== null) {
    return (
      typeof observed === "object" &&
      observed !== null &&
      Object.entries(desired).every(([key, value]) => covers(value, Reflect.get(observed, key)))
    );
  }
  return desired === observed;
};

const STRICTNESS = new Map<string, number>([
  ["ACCESS_LEVEL_PERMISSIVE", 0],
  ["ACCESS_LEVEL_RESTRICTED", 1],
]);

const strictest = Effect.fn(function* (tokens: readonly WorkloadTokenSpec[]) {
  let held: { token: WorkloadTokenSpec; strictness: number } | undefined;
  for (const token of tokens) {
    const level = accessLevelOf(token);
    if (level === undefined) continue;
    const strictness = STRICTNESS.get(level);
    if (strictness === undefined) {
      return yield* new DevboxWorkloadTokenUnknown({ accessLevel: level });
    }
    if (held === undefined || strictness > held.strictness) held = { token, strictness };
  }
  return held?.token;
});

const mergeServices = Effect.fn(function* (entries: readonly ServiceSpec[]) {
  const services: ServiceSpec[] = [];
  for (const entry of entries) {
    const named = entry.name;
    const same =
      named === undefined
        ? services.find((existing) => deepEqual(existing, entry))
        : services.find((existing) => existing.name === named);
    if (same === undefined) services.push(entry);
    else if (named !== undefined && !deepEqual(same, entry)) {
      return yield* new DevboxServiceConflict({ service: named });
    }
  }
  return services;
});

/**
 * The services and workload token a devbox gets from its own props and its
 * bindings. Services are the props' followed by every binding's; identical
 * entries collapse to one. The workload token is the prop's when set,
 * otherwise the strictest a binding asks for. `bindingServices` are the
 * services bindings alone ask for.
 */
export const resolveDevboxBindings = Effect.fn(function* (
  props: { services?: ServiceSpec[]; workloadToken?: WorkloadTokenSpec },
  bindings: readonly ResourceBinding<DevboxBindingContract>[],
) {
  const fromBindings = bindings.flatMap((binding) => binding.data.services ?? []);
  const services = yield* mergeServices([...(props.services ?? []), ...fromBindings]);
  const bindingServices = yield* mergeServices(fromBindings);
  const bindingToken = yield* strictest(
    bindings.flatMap((binding) => binding.data.workloadToken ?? []),
  );
  const workloadToken =
    accessLevelOf(props.workloadToken) !== undefined ? props.workloadToken : bindingToken;
  return { services, bindingServices, workloadToken };
});
