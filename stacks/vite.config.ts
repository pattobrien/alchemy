import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      "deploy:github": {
        command:
          "doppler run -c prod --project alchemy-v2 -- alchemy deploy ./src/github.ts --profile admin",
        cache: false,
      },
      "destroy:github": {
        command:
          "doppler run -c dev --project alchemy-v2 -- alchemy destroy ./src/github.ts --profile admin",
        cache: false,
      },
      "deploy:otel": {
        command: "alchemy deploy ./src/otel.ts --profile admin --stage prod",
        cache: false,
      },
      "destroy:otel": {
        command:
          "doppler run -c dev --project alchemy-v2 -- alchemy destroy ./src/otel.ts --profile admin",
        cache: false,
      },
      "destroy:otel:prod": {
        command: "alchemy destroy ./src/otel.ts --profile admin --stage prod",
        cache: false,
      },
      "logs:otel": {
        command: "doppler run -c dev --project alchemy-v2 -- alchemy logs ./src/otel.ts",
        cache: false,
      },
      "logs:otel:prod": {
        command: "alchemy logs ./src/otel.ts --profile admin --stage prod",
        cache: false,
      },
      nuke: { command: "node scripts/nuke.ts", cache: false },
      "nuke:local": { command: "node scripts/nuke.ts --local", cache: false },
      "clear:state": {
        command: "alchemy state unsafe nuke --config ./src/nuke.ts",
        cache: false,
      },
    },
  },
});
