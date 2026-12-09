import type { APIRoute } from "astro";
import { SPRITE_ICONS } from "../docs-icons";

const symbols = SPRITE_ICONS.map(
  ({ id, body }) => `<symbol id="${id}" viewBox="0 0 24 24">${body}</symbol>`,
).join("");

export const GET: APIRoute = () =>
  new Response(`<svg xmlns="http://www.w3.org/2000/svg">${symbols}</svg>`, {
    headers: { "Content-Type": "image/svg+xml" },
  });
