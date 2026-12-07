import { defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ generate: false, thirdPartyLicenses: true }),
  run: { tasks: { build: libraryBuild() } },
});
