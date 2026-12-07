import { defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ worker: true, sourceOnly: ["./Bootstrap/*"] }),
  run: {
    tasks: {
      build: libraryBuild(),
      "sync:permission-groups": {
        command: "bun scripts/sync-permission-groups.ts",
        cache: false,
      },
    },
  },
});
