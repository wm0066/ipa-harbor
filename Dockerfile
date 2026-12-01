# syntax=docker/dockerfile:1.7
# IPA Harbor 一体化构建：前端 React + 后端 Node + ipatool 二进制
# 用法：docker build -t ipa-harbor:latest .

############################
# 1. 前端构建（Vite + React）
############################
FROM node:22-bookworm-slim AS client-builder

WORKDIR /client
# 锁定 pnpm 版本，避免 corepack 拉到新版后 lockfile 的 overrides 校验失败
RUN npm install -g pnpm@10.28.2

COPY client/package.json client/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY client/ ./
# vite.config.js 中 outDir = ../server/static
RUN pnpm build


############################
# 2. 后端依赖 + ipatool 解压
############################
FROM node:22-bookworm-slim AS server-builder

WORKDIR /app
ARG TARGETARCH

COPY server/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server/ ./

# 从 bin/*.tar.gz 中按架构取出 ipatool 可执行文件
RUN set -ex && \
    case "$TARGETARCH" in \
      "amd64") TAR_FILE=$(ls bin/ipatool-*-linux-amd64.tar.gz | sort -V | tail -n 1) ;; \
      "arm64") TAR_FILE=$(ls bin/ipatool-*-linux-arm64.tar.gz | sort -V | tail -n 1) ;; \
      *) echo "Unsupported arch: $TARGETARCH" && exit 1 ;; \
    esac && \
    echo "Using ipatool archive: $TAR_FILE" && \
    mkdir -p /tmp/ipatool && \
    tar -xzf "$TAR_FILE" -C /tmp/ipatool && \
    IPATOOL_BIN=$(find /tmp/ipatool -type f -name '*ipatool*' | head -n 1) && \
    [ -n "$IPATOOL_BIN" ] || { echo "ipatool binary not found"; exit 1; } && \
    cp "$IPATOOL_BIN" /app/bin/ipatool && \
    chmod +x /app/bin/ipatool && \
    rm -rf /tmp/ipatool && \
    find /app/bin ! -name "ipatool" ! -name "LICENSE.txt" -type f -exec rm -f {} + && \
    rm -f /app/Dockerfile /app/.dockerignore

# 前端产物放入 server/static（app.js 会以静态站点方式提供）
COPY --from=client-builder /server/static ./static


############################
# 3. 运行时
############################
FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates openssl tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 1001 nodejs \
    && useradd -r -u 1001 -g nodejs -d /app -s /usr/sbin/nologin ij369

WORKDIR /app
ARG APP_VERSION=dev

ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    KEYCHAIN_PASSPHRASE="" \
    PORT=3080 \
    HTTPS_PORT=3443 \
    ALLOWED_DOMAINS="" \
    ENABLE_MORE_LOGS=false \
    ALLOW_LAN_ACCESS=true \
    TZ=Asia/Shanghai \
    # Linux 容器无 GUI keyring，避免 dbus 阻塞 ipatool 登录
    DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent \
    # ipatool 配置目录为 $HOME/.ipatool，指向 data 卷以便持久化
    HOME=/app/data

COPY --from=server-builder --chown=ij369:nodejs /app /app

RUN mkdir -p /app/data/.ipatool \
    && chown -R ij369:nodejs /app/data \
    && chmod 755 /app/data

USER ij369
VOLUME ["/app/data"]
EXPOSE 3080 3443

HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
    CMD curl -fsS "http://localhost:${PORT}/health" || exit 1

CMD ["node", "app.js"]
