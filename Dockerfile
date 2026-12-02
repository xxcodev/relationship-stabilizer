ARG NODE_BASE_IMAGE=node:24-bookworm-slim
FROM ${NODE_BASE_IMAGE} AS web-build

WORKDIR /app
COPY package.json package-lock.json vite.config.mjs ./
COPY web ./web
RUN npm ci --no-audit --no-fund --ignore-scripts \
    && npm run web:build

FROM ${NODE_BASE_IMAGE}

ENV NODE_ENV=production \
    DF_DOCKER=1 \
    DATA_DIR=/data \
    SHOTS_DIR=/data/shots \
    DASH_HOST=0.0.0.0 \
    DASH_PORT=9400 \
    TZ=Asia/Shanghai \
    DISPLAY=:99 \
    BROWSER_CHANNEL=chromium \
    BROWSER_HEADLESS=false \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright

WORKDIR /app
COPY package.json package-lock.json ./
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ca-certificates \
        fluxbox \
        fonts-noto-cjk \
        novnc \
        tini \
        tzdata \
        websockify \
        x11-utils \
        x11vnc \
        xvfb \
    && npm ci --omit=dev --no-audit --no-fund \
    && DEBIAN_FRONTEND=noninteractive node node_modules/playwright-core/cli.js install --with-deps chromium --no-shell --no-progress \
    && npm cache clean --force \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0750 /data \
    && chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH"

COPY src ./src
COPY --from=web-build /app/src/public ./src/public
COPY schema ./schema
COPY app/viewer.html ./app/viewer.html
COPY LICENSE README.md ./
RUN install -d -m 1777 /tmp/.X11-unix
# Checkouts on some NAS hosts carry restrictive (0700) file modes; COPY keeps
# them, which makes /app unreadable for the unprivileged node user. Relax read
# access for the app tree (directories and executables stay traversable).
RUN chmod -R a+rX /app

USER node
EXPOSE 9400
HEALTHCHECK --start-period=45s --interval=30s --timeout=4s \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.DASH_PORT + '/healthz', {signal: AbortSignal.timeout(2000)}).then(response => process.exit(response.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/docker.js"]
