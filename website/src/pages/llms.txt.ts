import type { APIRoute } from "astro";
import { llms } from "../llms-collection.ts";

export const GET: APIRoute = async () =>
  new Response((await llms()).index, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
