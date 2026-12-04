import { defineConfig } from "vite-plus";
import { libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ generate: false, worker: true, outDir: "dist" }),
});
