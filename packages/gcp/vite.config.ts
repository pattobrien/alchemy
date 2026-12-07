import { defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "@alchemy.run/vite-configs/pack";

export default defineConfig({
  pack: libraryPack({ sourceOnly: ["./Bootstrap/*"] }),
  run: { tasks: { build: libraryBuild() } },
});
