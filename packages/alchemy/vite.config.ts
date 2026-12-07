import { libraryBuild, libraryPack } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack({ generate: false, thirdPartyLicenses: true, readme: true }),
  test: { include: [] },
  run: {
    tasks: {
      build: libraryBuild(),
      "test:local": {
        command: "alchemy-test --tags '!live'",
        cache: false,
        dependsOn: [
          { task: "build", from: ["dependencies", "devDependencies", "peerDependencies"] },
        ],
      },
      "test:live": {
        command: "alchemy-test --tags live",
        cache: false,
        dependsOn: [
          { task: "build", from: ["dependencies", "devDependencies", "peerDependencies"] },
        ],
      },
    },
  },
});
