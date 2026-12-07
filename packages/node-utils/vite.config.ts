import { defaultExclude, defineConfig } from "vite-plus";
import { libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ generate: false, thirdPartyLicenses: true }),
  test: {
    exclude: [...defaultExclude, "test/watch-import-bun.test.ts"],
  },
});
