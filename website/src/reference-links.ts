/** Shared by the Worker and build output so links and redirects stay in sync. */
export function referenceDestination(
  redirects: Readonly<Record<string, string>>,
  href: string,
): string | undefined {
  const url = new URL(href, "https://alchemy.run");
  let pathname = url.pathname.replace(/\/$/, "");
  const markdown = pathname.endsWith(".md");
  if (markdown) pathname = pathname.slice(0, -3);
  const target = redirects[pathname];
  if (!target) return undefined;
  const [page, resource] = target.split("#");
  if (markdown) return `${page}.md${url.search}`;
  const anchor = url.hash ? `${resource}-${url.hash.slice(1)}` : resource;
  return `${page}${url.search}#${anchor}`;
}

/** Rewrite authored links without rewriting the hand-maintained guide sources. */
export function rewriteReferenceLinks(
  redirects: Readonly<Record<string, string>>,
  source: string,
): string {
  return source.replace(/(?:href=["']|\]\()(\/providers\/[^\s"'<>)]*)/g, (match, href: string) =>
    match.replace(href, referenceDestination(redirects, href) ?? href),
  );
}
