import { defineConfig } from "vite-plus";
import { libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ worker: true, sourceOnly: ["./Bootstrap"] }),
  run: {
    tasks: {
      audit: { command: "node scripts/audit-limrun.ts", cache: false },
    },
  },
});
