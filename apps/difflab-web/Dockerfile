FROM oven/bun:1.4.2-alpine AS base

WORKDIR /app

COPY package.json bun.lock* ./
COPY apps ./apps
COPY libs ./libs

RUN if [ -f bun.lock ]; then bun install --frozen-lockfile; else bun install; fi
RUN bun run --cwd apps/difflab-web build

FROM base AS cli-builder

ARG PREMISE_PACKAGE_VERSION=0.1.0

RUN bun build apps/difflab-cli/src/index.ts \
  --outdir /tmp/difflab-cli-dist \
  --target bun \
  --define "process.env.PREMISE_PACKAGE_VERSION=\"${PREMISE_PACKAGE_VERSION}\""

FROM oven/bun:1.4.2-slim AS sandbox-runner

LABEL org.opencontainers.image.title="difflab-sandbox-runner" \
  org.opencontainers.image.description="Non-root, zero-SSH Debian Slim Difflab Kubernetes and Compose sandbox runner image with mise" \
  org.opencontainers.image.licenses="Apache-2.0" \
  org.opencontainers.image.source="https://github.com/difflab-io/difflab"

# Strictly zero sshd / openssh-server and zero exposed inbound ports in sandbox runner images.
ENV BUN_INSTALL=/usr/local/bun
ENV HOME=/home/difflab
ENV PATH="/home/difflab/.local/share/mise/shims:/home/difflab/.local/bin:${PATH}"
ENV MISE_YES=1
ENV MISE_TRUSTED_CONFIG_PATHS=/workspace

COPY --from=cli-builder /tmp/difflab-cli-dist /app/difflab-cli

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    git \
    tar \
    tmux \
    xz-utils \
  && rm -rf /var/lib/apt/lists/* \
  && curl -fsSL https://mise.run | MISE_INSTALL_PATH=/usr/local/bin/mise sh \
  && chmod 0755 /usr/local/bin/mise \
  && mise --version \
  && mkdir -p /usr/local/bun \
  && bun install -g @earendil-works/pi-coding-agent \
  && rm -rf /usr/local/bun/install/cache /root/.bun/install/cache \
  && chmod -R a+rX /usr/local/bun /app/difflab-cli \
  && pi --version \
  && printf '#!/bin/sh\nexec bun /app/difflab-cli/index.js "$@"\n' > /usr/local/bin/difflab \
  && chmod 0755 /usr/local/bin/difflab \
  && difflab --version \
  && printf '%s\n' \
    'case ":$PATH:" in *":/home/difflab/.local/share/mise/shims:"*) ;; *) PATH="/home/difflab/.local/share/mise/shims:/home/difflab/.local/bin:$PATH" ;; esac' \
    'case ":$PATH:" in *":/usr/local/bun-node-fallback-bin:"*) ;; *) PATH="$PATH:/usr/local/bun-node-fallback-bin" ;; esac' \
    'export PATH' \
    > /etc/profile.d/difflab-mise.sh \
  && chmod 0644 /etc/profile.d/difflab-mise.sh \
  && groupadd --gid 10001 difflab \
  && useradd --uid 10001 --gid 10001 --create-home --home-dir /home/difflab --shell /bin/bash difflab \
  && mkdir -p /workspace /home/difflab/.difflab /home/difflab/.local/bin /home/difflab/.local/share/mise/shims /home/difflab/.cache/mise \
  && git config --file /home/difflab/.gitconfig user.name "Difflab Sandbox" \
  && git config --file /home/difflab/.gitconfig user.email "sandbox@difflab.local" \
  && chown -R 10001:10001 /workspace /home/difflab

ENV NODE_ENV=production
ENV SHELL=/bin/bash
ENV DIFFLAB_HOME=/home/difflab/.difflab
ENV DIFFLAB_LOG=info
ENV DIFFLAB_LOG_FORMAT=jsonl

WORKDIR /workspace

USER 10001:10001

CMD ["difflab", "sandbox", "up", "--env", "remote", "--mux", "tmux", "--once"]

FROM sandbox-runner AS remote-runner

FROM oven/bun:1.4.2-alpine AS web

LABEL org.opencontainers.image.title="difflab-web" \
  org.opencontainers.image.description="Non-root PostgreSQL-only Difflab web application and API server" \
  org.opencontainers.image.licenses="Apache-2.0" \
  org.opencontainers.image.source="https://github.com/difflab-io/difflab"

WORKDIR /app

COPY package.json bun.lock* ./
COPY apps/difflab-web/package.json ./apps/difflab-web/package.json
COPY apps/difflab-cli/package.json ./apps/difflab-cli/package.json
COPY libs ./libs

RUN if [ -f bun.lock ]; then bun install --production --frozen-lockfile; else bun install --production; fi \
  && rm -rf /root/.bun/install/cache

COPY --from=base /app/apps/difflab-web/build ./apps/difflab-web/build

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
