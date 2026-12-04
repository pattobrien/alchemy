import { defineConfig } from "vite-plus";
import { libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ generate: false, thirdPartyLicenses: true, readme: true }),
  run: {
    tasks: {
      test: {
        command: "alchemy-test",
        cache: false,
        dependsOn: ["@alchemy.run/frontend-frameworks#build"],
      },
    },
  },
});
