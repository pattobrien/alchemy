import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      test: {
        command: "alchemy-test --tags 'unit || local'",
        cache: false,
        dependsOn: [
          "@alchemy.run/cloudflare-runtime#build",
          "@alchemy.run/frontend-frameworks#build",
        ],
      },
      "test:live": {
        command: "alchemy-test --tags live",
        cache: false,
        dependsOn: [
          "@alchemy.run/cloudflare-runtime#build",
          "@alchemy.run/frontend-frameworks#build",
        ],
      },
      "test:aws:floci": {
        command: "node scripts/test-aws-floci.ts",
        cache: false,
        dependsOn: ["@distilled.cloud/aws#build"],
      },
      "test:examples": { command: "node scripts/test-examples.ts", cache: false },
      "fake-profiles": { command: "node scripts/with-fake-profiles.ts", cache: false },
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
