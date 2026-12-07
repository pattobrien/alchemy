import { defineConfig } from "vite-plus";

export default defineConfig({
  test: { include: [] },
  run: {
    tasks: {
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
      "test:aws:floci": {
        command: "node scripts/test-aws-floci.ts",
        cache: false,
        dependsOn: ["@distilled.cloud/aws#build"],
      },
      "test:examples": { command: "node scripts/test-examples.ts", cache: false },
      "fake-profiles": { command: "node scripts/with-fake-profiles.ts", cache: false },
      "aws:leak-sweep": { command: "node scripts/aws-leak-sweep.ts", cache: false },
      "floci:build": {
        command: "docker build -t floci:dev -f docker/Dockerfile .",
        cwd: "../../submodules/floci",
        cache: false,
      },
      "floci:build:native": {
        command: "docker build -t floci:dev -f docker/Dockerfile.native .",
        cwd: "../../submodules/floci",
        cache: false,
      },
      "floci:dev": { command: "./mvnw quarkus:dev", cwd: "../../submodules/floci", cache: false },
    },
  },
});
