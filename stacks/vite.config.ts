import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      "infra:plan": { command: "alchemy plan", cache: false },
      "infra:deploy": { command: "alchemy deploy", cache: false },
      "infra:destroy": { command: "alchemy destroy", cache: false },
      "infra:logs": { command: "alchemy logs", cache: false },
      nuke: { command: "node scripts/nuke.ts", cache: false },
      "nuke:local": { command: "node scripts/nuke.ts --local", cache: false },
      "clear:state": {
        command: "alchemy state unsafe nuke --config ./src/nuke.ts",
        cache: false,
      },
    },
  },
});
