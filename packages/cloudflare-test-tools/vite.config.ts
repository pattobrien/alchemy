import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type UserConfig } from "vite-plus";

type TaskDefinition = NonNullable<NonNullable<UserConfig["run"]>["tasks"]>[string];
type Task = Exclude<TaskDefinition, string | Array<string>>;
type InputEntry = NonNullable<Exclude<Task["cache"], boolean | undefined>["input"]>[number];

interface Fixture {
  readonly args?: string;
  readonly env?: ReadonlyArray<string>;
  readonly rewritten?: ReadonlyArray<string>;
  readonly unread?: ReadonlyArray<string>;
}

const rewrittenByPlaywright = [
  "test-results",
  "node_modules/.vite",
  "node_modules/.cache",
  "node_modules/.mf",
  ".astro",
  ".nuxt",
  ".next",
  ".open-next",
  ".svelte-kit/generated",
];

const fixturesDir = fileURLToPath(new URL("../frontend-frameworks/fixtures", import.meta.url));

const fixtures = readdirSync(fixturesDir, { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      readdirSync(`${fixturesDir}/${entry.name}`).some((file) =>
        /^playwright\.config\.(ts|mjs)$/.test(file),
      ),
  )
  .map((entry) => entry.name)
  .sort();

const overrides: Record<string, Fixture> = {
  sveltekit: { args: "--tsconfig ../tsconfig.playwright.json", rewritten: [".svelte-kit"] },
  "sveltekit-spa": { args: "--tsconfig ../tsconfig.playwright.json", rewritten: [".svelte-kit"] },
  nextjs: { rewritten: ["dist"], unread: ["*.md"] },
  "nextjs-isr": { rewritten: ["dist"] },
  "tanstack-start": { env: ["TEST_POSTGRES_URL"] },
};

const unknownOverrides = Object.keys(overrides).filter((name) => !fixtures.includes(name));
if (unknownOverrides.length > 0) {
  throw new Error(`No Playwright fixture named ${unknownOverrides.join(", ")} in ${fixturesDir}`);
}

const excluded = (path: string): Array<InputEntry> => [
  { pattern: `!${path}`, base: "workspace" },
  { pattern: `!${path}/**`, base: "workspace" },
];

const e2e = (
  name: string,
  { args, env = [], rewritten = [], unread = [] }: Fixture = {},
): Task => ({
  command: [
    "node ../../../cloudflare-test-tools/src/e2e/Cli.ts build",
    args === undefined ? "playwright test" : `playwright test ${args}`,
  ],
  cwd: `../frontend-frameworks/fixtures/${name}`,
  dependsOn: [{ task: "build", from: "dependencies" }, "playwright-install"],
  cache: {
    env: [...env],
    input: [
      { auto: true },
      ...[...rewrittenByPlaywright, ...rewritten].flatMap((dir) =>
        excluded(`packages/frontend-frameworks/fixtures/${name}/${dir}`),
      ),
      ...unread.map((pattern): InputEntry => ({ pattern: `!${pattern}`, base: "workspace" })),
    ],
  },
});

export default defineConfig({
  run: {
    tasks: {
      e2e: { command: "bun run src/e2e/Cli.ts", cache: false },
      "playwright-install": { command: "playwright install chromium", cache: false },
      ...Object.fromEntries(fixtures.map((name) => [`e2e:${name}`, e2e(name, overrides[name])])),
      "e2e:fixtures": {
        command: [],
        dependsOn: fixtures.map((name) => `e2e:${name}`),
      },
    },
  },
});
