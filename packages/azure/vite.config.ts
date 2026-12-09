import { libraryBuild, libraryPack, libraryTypecheck } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack({ sourceOnly: ["./Bootstrap/*"] }),
  run: {
    tasks: {
      build: libraryBuild(),
      typecheck: libraryTypecheck(),
      "audit:service": { command: "node scripts/audit-service.ts", cache: false },
    },
  },
});
