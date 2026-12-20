FROM oven/bun:1.4.2-alpine AS base

WORKDIR /app

COPY package.json bun.lock ./
COPY apps ./apps
COPY libs ./libs

RUN bun install --frozen-lockfile
RUN bun run --cwd apps/difflab-web build

FROM base AS remote-runner

RUN apk add --no-cache git bash tmux ca-certificates nodejs \
  && bun install -g @earendil-works/pi-coding-agent \
  && pi --version \
  && git config --global user.name "Difflab Sandbox" \
  && git config --global user.email "sandbox@difflab.local"

CMD ["bun", "apps/difflab-cli/src/index.ts", "sandbox", "up", "--env", "remote", "--mux", "tmux"]

FROM base AS web

ENV HOST=0.0.0.0
ENV PORT=8787
EXPOSE 8787

CMD ["bun", "apps/difflab-web/build/server.js"]
