FROM oven/bun:1.4.2-alpine

RUN apk add --no-cache git bash tmux ca-certificates

WORKDIR /app

COPY package.json bun.lock ./
COPY apps ./apps
COPY libs ./libs

RUN bun install --frozen-lockfile
RUN bun run --cwd apps/difflab-web build

ENV HOST=0.0.0.0
ENV PORT=8787
EXPOSE 8787

CMD ["bun", "apps/difflab-web/build/server.js"]
