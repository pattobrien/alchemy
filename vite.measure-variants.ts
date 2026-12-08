import type { OxlintConfig, OxlintOverride } from "vite-plus/lint";
import single from "./oxlint.config.ts";

const typedIgnores = [
  "submodules/**",
  "packages/alchemy/test/**",
  "packages/integration-tests/test/**",
  "packages/domain/test/**",
  "packages/alchemy-test/**",
  "examples/**",
  "demos/**",
  "**/fixtures/**",
  "**/*.test.ts",
  "packages/*/test/types/**",
  "**/vite.config.ts",
  "**/oxlint.config.ts",
  "vite.*.config.ts",
];

const isJs = (rule: string) => rule.startsWith("alchemy/");

const keep = (overrides: ReadonlyArray<OxlintOverride>, pick: (rule: string) => boolean) =>
  overrides.flatMap((override) => {
    const rules = Object.fromEntries(
      Object.entries(override.rules ?? {}).filter(([rule]) => pick(rule)),
    );
    return Object.keys(rules).length === 0 ? [] : [{ ...override, rules }];
  });

const overrides = single.overrides ?? [];
const untyped = overrides.slice(0, 2);
const rest = overrides.slice(2);

export const singleNoJs: OxlintConfig = {
  ...single,
  jsPlugins: [],
  overrides: [...untyped, ...keep(rest, (rule) => !isJs(rule))],
};

export const typedScopeJs: OxlintConfig = {
  ...single,
  ignorePatterns: typedIgnores,
  overrides: rest,
};

export const typedScopeNoJs: OxlintConfig = {
  ...single,
  jsPlugins: [],
  ignorePatterns: typedIgnores,
  overrides: keep(rest, (rule) => !isJs(rule)),
};

const withoutImport = (config: OxlintConfig): OxlintConfig => ({
  ...config,
  plugins: (config.plugins ?? []).filter((plugin) => plugin !== "import"),
});

export const typedScopeJsNoImport = withoutImport(typedScopeJs);

export const singleNoImport = withoutImport(single);

export const typedScopeNoJsNoImport = withoutImport(typedScopeNoJs);

export const typedScopeJsLoadedNoRules: OxlintConfig = {
  ...typedScopeNoJs,
  jsPlugins: single.jsPlugins,
};
