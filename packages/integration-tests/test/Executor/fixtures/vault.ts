import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const vault = defineProvider({
  name: "Vault",
  auth: {
    token: secrets({
      label: "Token",
      fields: object({ id: string(), secret: string() }),
    }),
  },
});

const tools = router({
  ping: query({ description: "Answers pong.", input: object({}) }, async () => ({
    message: "pong",
  })),
});

export const definition = defineApp({ app: { accounts: { vault } } }, async () => ({ tools }));
