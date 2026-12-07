import { defaultExclude, defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "@alchemy.run/vite-configs/pack";

export default defineConfig({
  pack: libraryPack({ generate: false, thirdPartyLicenses: true }),
  run: { tasks: { build: libraryBuild() } },
  test: {
    exclude: [...defaultExclude, "test/watch-import-bun.test.ts"],
  },
});
