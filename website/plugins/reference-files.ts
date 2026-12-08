import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ApiReference } from "../../scripts/generate-api-reference.ts";

/** What `generate:api-reference` stores for the build to read. */
export type StoredReference = Pick<ApiReference, "pages" | "sidebar">;

const referenceFile = fileURLToPath(
  new URL("../src/generated/api-reference.json", import.meta.url),
);
const redirectsFile = fileURLToPath(
  new URL("../src/generated/reference-redirects.json", import.meta.url),
);

const write = async (file: string, content: string) => {
  const current = await fs.readFile(file, "utf8").catch(() => undefined);
  if (current === content) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
};

export const writeReferenceRedirects = (redirects: ApiReference["redirects"]) =>
  write(redirectsFile, `${JSON.stringify(redirects, null, 2)}\n`);

export const writeReference = async (reference: ApiReference) => {
  const stored: StoredReference = { pages: reference.pages, sidebar: reference.sidebar };
  await write(referenceFile, JSON.stringify(stored));
  await writeReferenceRedirects(reference.redirects);
};

const read = async (file: string) =>
  JSON.parse(
    await fs.readFile(file, "utf8").catch((cause: unknown) => {
      throw new Error(
        `${path.relative(process.cwd(), file)} is missing. Run \`vp run website#generate:api-reference\`.`,
        { cause },
      );
    }),
  );

export const readReference = (): Promise<StoredReference> => read(referenceFile);

/** The redirects last written, for the Worker and for hooks that run after a build. */
export const readReferenceRedirects = (): Promise<ApiReference["redirects"]> => read(redirectsFile);
