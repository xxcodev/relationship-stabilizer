ARG NODE_BASE_IMAGE=node:24-bookworm-slim

# Normalize version to 0.0.0 with pinned mtime so version bumps alone never
# invalidate cached npm dependencies or the ~320MB Playwright Chromium layer.
FROM ${NODE_BASE_IMAGE} AS deps-manifest
WORKDIR /src
COPY package.json package-lock.json ./
RUN node -e '\
  const fs = require("node:fs"); \
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8")); \
  const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8")); \
  pkg.version = "0.0.0"; \
  delete pkg.build; \
  lock.version = "0.0.0"; \
  if (lock.packages && lock.packages[""]) lock.packages[""].version = "0.0.0"; \
  fs.mkdirSync("/deps", { recursive: true }); \
  for (const [name, obj] of [["package.json", pkg], ["package-lock.json", lock]]) { \
    const p = "/deps/" + name; \
    fs.writeFileSync(p, JSON.stringify(obj, null, 2)); \
    fs.chmodSync(p, 0o644); \
    fs.utimesSync(p, 0, 0); \
  }'

FROM ${NODE_BASE_IMAGE} AS web-build
WORKDIR /app
COPY --from=deps-manifest /deps/package.json /deps/package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY vite.config.mjs ./
COPY web ./web
RUN npm run web:build

FROM ${NODE_BASE_IMAGE} AS prod-deps
WORKDIR /app
COPY --from=deps-manifest /deps/package.json /deps/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force \
    && chmod -R a+rX /app/node_modules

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

# 1. Static OS / X11 / VNC / CJK font packages (~180MB) — independent of repo files.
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
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0750 /data \
    && install -d -m 1777 /tmp/.X11-unix

# 2. Production node_modules (~15MB) & Playwright Chromium (~320MB) — cached across
# code edits and version bumps; only rebuilt when dependencies actually change.
COPY --from=prod-deps /app/node_modules ./node_modules
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive node node_modules/playwright-core/cli.js install --with-deps chromium --no-shell --no-progress \
    && rm -rf /var/lib/apt/lists/* \
    && chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH"

# 3. App code, real package.json (current version), and built frontend (~2MB).
COPY package.json package-lock.json LICENSE README.md ./
COPY src ./src
COPY --from=web-build /app/src/public ./src/public
COPY schema ./schema
COPY app/viewer.html ./app/viewer.html
# Checkouts on some NAS hosts carry restrictive (0700) file modes; relax read
# access on copied app files only (without touching cached node_modules).
# Also install a Chromium managed policy blocking custom external URL schemes (e.g. douyin://)
# so Linux Chromium never pops up a native "Open xdg-open?" dialog over login or auto-refresh.
RUN chmod -R a+rX /app/src /app/schema /app/app /app/package.json /app/package-lock.json /app/LICENSE /app/README.md \
    && for dir in /etc/opt/chrome/policies/managed /etc/chromium/policies/managed /etc/chromium-browser/policies/managed; do \
        mkdir -p "$dir" \
        && printf '%s\n' '{"URLBlocklist":["*"],"URLAllowlist":["http://*","https://*","ws://*","wss://*","about:*","about://*","blob:*","blob://*","data:*","javascript:*","chrome://*","chrome-extension://*","chrome-error://*","chrome-untrusted://*","devtools://*","filesystem:*","file://*"]}' > "$dir/block-external-protocols.json"; \
    done

USER node
EXPOSE 9400
HEALTHCHECK --start-period=45s --interval=30s --timeout=4s \
    CMD ["node", "-e", "const tls=Boolean((process.env.DASH_TLS_CERT||'').trim());const m=require(tls?'node:https':'node:http');const r=m.request({hostname:'127.0.0.1',port:process.env.DASH_PORT,path:'/healthz',...(tls?{rejectUnauthorized:false}:{})},res=>process.exit(res.statusCode>=200&&res.statusCode<300?0:1));r.setTimeout(2000,()=>process.exit(1));r.on('error',()=>process.exit(1));r.end()"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/docker.js"]
