import { libraryBuild, libraryPack } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack({ generate: false, thirdPartyLicenses: true, readme: true }),
  test: { include: [] },
  run: {
    tasks: {
      build: libraryBuild(),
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
