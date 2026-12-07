import { defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ sourceOnly: ["./Bootstrap/*"] }),
  run: { tasks: { build: libraryBuild() } },
});
