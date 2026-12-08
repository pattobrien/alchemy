import { libraryBuild, libraryPack, libraryTypecheck } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

const project = (hooks: "stack" | "list") => ({
  extends: true as const,
  test: {
    name: `hooks-${hooks}`,
    sequence: { hooks },
  },
});

export default defineConfig({
  pack: libraryPack(),
  test: {
    include: ["vitest/**/*.test.ts"],
    projects: [project("stack"), project("list")],
  },
  run: {
    tasks: {
      build: libraryBuild(),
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
