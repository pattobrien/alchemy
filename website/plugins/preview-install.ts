import type { ExpressiveCodePlugin } from "@astrojs/starlight/expressive-code";

/**
 * Install specs for alchemy's own packages (`alchemy`, `@alchemy.run/*`).
 *
 * A build with `PREVIEW_PACKAGES` set installs from the preview registry at
 * `branch:main`, a tag the registry always resolves.
 * `scripts/stamp-preview-tag.ts` then points the built pages at the deployed
 * commit's packages, so the build itself is the same for every commit. Every
 * other build installs `@latest` from npm.
 */
export const installSpec = (name: string) =>
  process.env.PREVIEW_PACKAGES ? `https://pkg.alchemy.run/${name}/branch:main` : `${name}@latest`;

/** Every {@link installSpec} a preview build renders, capturing all but the tag. */
export const UNSTAMPED_SPEC =
  /(https:\/\/pkg\.alchemy\.run\/(?:alchemy|@alchemy\.run\/[a-z0-9-]+)\/)branch:main/g;

const INSTALL =
  /^\s*(?:npm (?:i|install|add)|pnpm (?:add|i|install)|bun (?:add|i|install)|yarn add)\b/;
// `alchemy` or `@alchemy.run/<name>`, with any `@<version>`, as a whole
// (optionally quoted) argument.
const PACKAGE = /(?<=^|\s)(["']?)(alchemy|@alchemy\.run\/[a-z0-9-]+)(?:@[\w.^~-]+)?\1(?=\s|$)/g;

/** Rewrites install commands in code blocks to {@link installSpec}. */
export function previewInstallUrls(): ExpressiveCodePlugin {
  return {
    name: "preview-install-urls",
    hooks: {
      preprocessCode({ codeBlock }) {
        for (const line of codeBlock.getLines()) {
          if (!INSTALL.test(line.text)) continue;
          // Edit right to left so earlier columns stay valid.
          for (const match of [...line.text.matchAll(PACKAGE)].reverse()) {
            const [whole, quote, name] = match;
            line.editText(
              match.index,
              match.index + whole.length,
              `${quote}${installSpec(name!)}${quote}`,
            );
          }
        }
      },
    },
  };
}
