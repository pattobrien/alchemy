import { getCollection } from "astro:content";
import { sidebar } from "virtual:alchemy/api-reference";
import { renderLlms, type LlmsPage } from "./llms.ts";

const docsDir = "src/content/docs/";

/** `llms.txt` and `llms-full.txt`, rendered from the docs collection. */
export async function llms() {
  const pages = (await getCollection("docs")).map((entry): LlmsPage => {
    const slug = entry.filePath!.slice(docsDir.length).replace(/\.[^./]+$/, "");
    return {
      href: `/${slug}`.replace(/\/index$/, "") || "/",
      slug,
      title: entry.data.title,
      description: entry.data.description ?? entry.data.excerpt ?? "",
      draft: entry.data.draft,
      order: entry.data.sidebar.order ?? Number.POSITIVE_INFINITY,
    };
  });
  return renderLlms(
    pages,
    sidebar.map((provider) => provider.label),
  );
}
