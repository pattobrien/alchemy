import { defineConfig } from "vite-plus";
import { libraryBuild, libraryPack } from "../../scripts/pack-config.ts";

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
      test: {
        command: "vp test",
        dependsOn: [
          { task: "build", from: ["dependencies", "devDependencies", "peerDependencies"] },
        ],
      },
    },
  },
});
