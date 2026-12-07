import { defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ worker: true }),
  run: { tasks: { build: libraryBuild() } },
});
