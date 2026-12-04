/**
 * Oxlint JS plugin rule: API-generator JSDoc keeps its metadata tags
 * (`@resource`, `@product`, …) at the end of the block, and uses `###` /
 * `**Example:**` instead of the legacy `@section` / `@example` tags.
 */

type Comment = { type: string; value: string; range: [number, number]; loc: unknown };
type Node = { type: string; [key: string]: any };

interface Fixer {
  replaceTextRange(range: [number, number], text: string): unknown;
}

interface Context {
  sourceCode: { getAllComments(): Array<Comment> };
  report(descriptor: { loc: unknown; message: string; fix?: (fixer: Fixer) => unknown }): void;
}

const pageTag = /^\s*\*\s+@(resource|binding|layer|primitive)\b/;
const generatorTag =
  /^\s*\*\s+@(resource|binding|layer|primitive|product|category|group|label|title|provides|peer)\b/;
const sectionTag = /^(\s*\*\s+)@section(?:\s+(.*))?$/;
const exampleTag = /^(\s*\*\s+)@example(?:\s+(.*))?$/;

export function fixBlock(block: string): string {
  const lines = block.split("\n");
  const isPage = lines.some((line) => pageTag.test(line));
  const hasSections = lines.some((line) => sectionTag.test(line));
  if (!isPage && !hasSections) return block;

  const metadata: Array<string> = [];
  const body: Array<string> = [];
  let insideFence = false;

  for (const line of lines) {
    if (
      line
        .trim()
        .replace(/^\*\s?/, "")
        .startsWith("```")
    ) {
      insideFence = !insideFence;
    }

    if (isPage && !insideFence && generatorTag.test(line)) {
      metadata.push(line);
      continue;
    }

    if (!insideFence) {
      const section = line.match(sectionTag);
      if (section) {
        body.push(`${section[1]}### ${section[2]?.trim() || "Examples"}`);
        continue;
      }

      const example = line.match(exampleTag);
      if (example) {
        body.push(`${example[1]}**Example:** ${example[2]?.trim() || "Example"}`);
        continue;
      }
    }

    body.push(line);
  }

  const close = body.pop();
  if (close === undefined || !close.trim().endsWith("*/")) return block;

  while (body.at(-1)?.trim() === "*") body.pop();
  const commentPrefix = metadata[0]?.match(/^(\s*\*)/)?.[1];
  if (body.length > 1 && commentPrefix) body.push(commentPrefix);
  body.push(...metadata, close);
  return body.join("\n");
}

export const apiJsdocLayout = {
  meta: {
    type: "layout",
    fixable: "code",
    docs: {
      description: "Keep API-generator metadata tags last in a JSDoc block, after sections.",
    },
  },
  create: (context: Context) => ({
    Program(_program: Node) {
      for (const comment of context.sourceCode.getAllComments()) {
        if (comment.type !== "Block" || !comment.value.startsWith("*")) continue;
        const block = `/*${comment.value}*/`;
        const fixed = fixBlock(block);
        if (fixed === block) continue;
        context.report({
          loc: comment.loc,
          message:
            "API JSDoc layout: put generator tags last and use `###` / `**Example:**` for sections.",
          fix: (fixer) => fixer.replaceTextRange(comment.range, fixed),
        });
      }
    },
  }),
};
