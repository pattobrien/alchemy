import { defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ generate: false, worker: true, outDir: "dist" }),
  run: { tasks: { build: libraryBuild({ outDir: "dist" }) } },
});
