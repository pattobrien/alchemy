import { libraryBuild, libraryPack, libraryTypecheck } from "@alchemy.run/vite-configs/pack";
import { defaultExclude, defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack({ generate: false, thirdPartyLicenses: true }),
  run: { tasks: { build: libraryBuild(), typecheck: libraryTypecheck() } },
  test: {
    exclude: [...defaultExclude, "test/watch-import-bun.test.ts"],
  },
});
