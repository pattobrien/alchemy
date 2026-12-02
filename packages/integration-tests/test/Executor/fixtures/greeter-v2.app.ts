import { type App, defineApp, object, query, router } from "apps";
import { greeting } from "./greeting.ts";

const tools = router({
  greet: query({ description: "Greets the caller twice.", input: object({}) }, async () => ({
    message: `${greeting("alchemy")}, ${greeting("again")}`,
  })),
});

const app: App<{}, { tools: typeof tools }> = defineApp({}, async () => ({ tools }));

export default app;
