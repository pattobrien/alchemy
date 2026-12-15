import { alchemyTest } from "@alchemy.run/vite-configs/pack";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: { include: [] },
  run: {
    tasks: {
      test: alchemyTest({
        defaultPaths: ["test/Domain", "test/Cli/ProviderCheckEnv.test.ts"],
      }),
      "test:aws:floci": {
        command: "node scripts/test-aws-floci.ts",
        cache: false,
        dependsOn: ["@distilled.cloud/aws#pack"],
      },
      "test:examples": { command: "node scripts/test-examples.ts", cache: false },
      "fake-profiles": { command: "node scripts/with-fake-profiles.ts", cache: false },
      "aws:leak-sweep": {
        command: "node scripts/aws-leak-sweep.ts",
        cache: false,
        dependsOn: ["@distilled.cloud/aws#pack"],
      },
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
