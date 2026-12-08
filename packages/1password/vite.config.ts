import { libraryBuild, libraryPack, libraryTypecheck } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack(),
  run: { tasks: { build: libraryBuild(), typecheck: libraryTypecheck() } },
});
