import { defineConfig } from "vite-plus";
import { libraryPack } from "../../scripts/pack-config.ts";

const project = (hooks: "stack" | "list") => ({
  extends: true as const,
  test: {
    name: `hooks-${hooks}`,
    sequence: { hooks },
  },
});

export default defineConfig({
  pack: { ...libraryPack(), exports: false },
  test: {
    include: ["vitest/**/*.test.ts"],
    projects: [project("stack"), project("list")],
  },
  run: {
    tasks: {
      test: {
        command: "vp test",
        dependsOn: [
          { task: "build", from: ["dependencies", "devDependencies", "peerDependencies"] },
        ],
      },
    },
  },
});
