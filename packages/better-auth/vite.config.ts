import {
  dependencyBuilds,
  libraryBuild,
  libraryPack,
  libraryTypecheck,
} from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: libraryPack({ worker: true }),
  test: { include: [] },
  run: {
    tasks: {
      build: libraryBuild(),
      typecheck: libraryTypecheck(),
      test: {
        command: "alchemy-test",
        cache: false,
        dependsOn: [dependencyBuilds],
      },
    },
  },
});
