import { defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "../../scripts/pack-config.ts";

export default defineConfig({
  pack: libraryPack({ generate: false, thirdPartyLicenses: true, readme: true }),
  run: {
    tasks: {
      build: libraryBuild(),
      test: {
        command: "alchemy-test --tags 'unit || local'",
        cache: false,
        dependsOn: ["@alchemy.run/frontend-frameworks#build"],
      },
      "test:live": {
        command: "alchemy-test --tags live",
        cache: false,
        dependsOn: ["@alchemy.run/frontend-frameworks#build"],
      },
    },
  },
});
