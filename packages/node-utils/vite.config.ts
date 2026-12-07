import { defaultExclude, defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ generate: false, thirdPartyLicenses: true }),
  run: { tasks: { build: libraryBuild() } },
  test: {
    exclude: [...defaultExclude, "test/watch-import-bun.test.ts"],
  },
});
