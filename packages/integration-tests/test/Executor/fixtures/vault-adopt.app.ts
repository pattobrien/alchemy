import * as Executor from "@alchemy.run/executor";
import { definition } from "./vault.ts";

export default Executor.App(
  "Vault",
  { main: import.meta.url, name: "alchemy-it-vault-adopt" },
  definition,
);
