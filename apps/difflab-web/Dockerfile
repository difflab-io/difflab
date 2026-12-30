FROM oven/bun:1.4.2-alpine AS base

WORKDIR /app

COPY package.json bun.lock* ./
COPY apps ./apps
COPY libs ./libs

RUN if [ -f bun.lock ]; then bun install --frozen-lockfile; else bun install; fi
RUN bun run --cwd apps/difflab-web build

FROM base AS remote-runner

RUN apk add --no-cache git bash tmux ca-certificates nodejs \
  && bun install -g @earendil-works/pi-coding-agent \
  && pi --version \
  && git config --global user.name "Difflab Sandbox" \
  && git config --global user.email "sandbox@difflab.local"

CMD ["bun", "apps/difflab-cli/src/index.ts", "sandbox", "up", "--env", "remote", "--mux", "tmux"]

FROM base AS web

RUN addgroup -g 10001 -S difflab \
  && adduser -u 10001 -S -G difflab -h /tmp difflab

ENV NODE_ENV=production
ENV HOME=/tmp
ENV HOST=0.0.0.0
ENV PORT=8787

EXPOSE 8787

USER 10001:10001

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '8787') + '/api/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["bun", "apps/difflab-web/build/server.js"]
