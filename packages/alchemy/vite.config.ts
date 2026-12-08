import { libraryBuild, libraryPack, libraryTypecheck } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack({ generate: false, thirdPartyLicenses: true, readme: true }),
  test: { include: [] },
  run: {
    tasks: {
      build: libraryBuild(),
      typecheck: libraryTypecheck(),
      test: {
        command: "alchemy-test",
        cache: false,
        dependsOn: [
          { task: "build", from: ["dependencies", "devDependencies", "peerDependencies"] },
        ],
      },
    },
  },
});
