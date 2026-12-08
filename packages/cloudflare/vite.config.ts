import { libraryBuild, libraryPack, libraryTypecheck } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack({ worker: true, sourceOnly: ["./Bootstrap/*"] }),
  run: {
    tasks: {
      build: libraryBuild(),
      typecheck: libraryTypecheck(),
      "sync:permission-groups": {
        command: "bun scripts/sync-permission-groups.ts",
        cache: false,
      },
    },
  },
});
