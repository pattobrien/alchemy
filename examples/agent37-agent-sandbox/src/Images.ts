import * as Agent37 from "@alchemy.run/agent37";
import * as Dockerfile from "@alchemy.run/docker/Dockerfile";

export const REPO = "/opt/repo";

export const Repo = Agent37.Template("Repo", {
  dockerfile: Dockerfile.inline`
    FROM node:24-bookworm-slim
    RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
      && rm -rf /var/lib/apt/lists/*
    RUN npm install -g pnpm
    RUN git clone --depth 1 https://github.com/sindresorhus/is /opt/repo
    USER node
    WORKDIR /home/node
    CMD ["sleep", "infinity"]
  `,
});
