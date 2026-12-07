import { defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "@alchemy.run/vite-configs/pack";

export default defineConfig({
  pack: libraryPack({ worker: true }),
  run: { tasks: { build: libraryBuild() } },
});
