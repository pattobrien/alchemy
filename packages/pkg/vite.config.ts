import { libraryBuild, libraryPack, libraryTypecheck } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack({ generate: false, worker: true, outDir: "dist" }),
  run: {
    tasks: {
      build: libraryBuild({ outDir: "dist" }),
      typecheck: libraryTypecheck(),
      test: {
        command: "vp test",
        dependsOn: [
          { task: "build", from: ["dependencies", "devDependencies", "peerDependencies"] },
        ],
      },
    },
  },
});
