#!/usr/bin/env bash
# 从备份包恢复 IPA Harbor（含部署配置与运行状态）
# 用法：./restore.sh backups/ipa-harbor-20261130-081500.tar.gz
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

ARCHIVE="${1:-}"
[[ -f "$ARCHIVE" ]] || { echo "用法：./restore.sh <备份包.tar.gz>" >&2; exit 1; }

echo "备份包：$ARCHIVE"

# 1. 停服务
docker compose down >/dev/null 2>&1 || true

# 2. 解包到临时目录
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
tar xzf "$ARCHIVE" -C "$STAGE"

# 3. 还原部署配置（保留现有 .env 时先备份）
for f in "$STAGE"/deploy/*; do
  [[ -e "$f" ]] || continue
  base=$(basename "$f")
  if [[ "$base" == ".env" && -f .env ]]; then
    cp -a .env ".env.bak.$(date +%Y%m%d-%H%M%S)"
    echo "已备份现有 .env"
  fi
  cp -a "$f" ./
done

# 4. 还原状态
mkdir -p data
if [[ -f "$STAGE/state/users.db" ]]; then
  cp -a "$STAGE/state/users.db" data/
fi
if [[ -d "$STAGE/state/.ipatool" ]]; then
  rm -rf data/.ipatool
  cp -a "$STAGE/state/.ipatool" data/
fi
if [[ -d "$STAGE/state/accounts" ]]; then
  rm -rf data/accounts
  cp -a "$STAGE/state/accounts" data/
fi
[[ -f "$STAGE/state/.active-apple-account.json" ]] && \
  cp -a "$STAGE/state/.active-apple-account.json" data/
shopt -s nullglob
for ipa in "$STAGE"/state/*.ipa; do cp -a "$ipa" data/; done
shopt -u nullglob

# 5. 修正属主（容器内以 uid 1001 运行）
chown -R 1001:1001 data
chmod 755 data

# 6. 启动
echo "启动服务…"
docker compose up -d

printf '等待就绪'
for _ in $(seq 1 45); do
  if curl -fsS -m 3 "http://127.0.0.1:$(grep -E '^HTTP_PORT=' .env | cut -d= -f2 || echo 3388)/health" >/dev/null 2>&1; then
    echo; echo "恢复完成，服务已就绪"
    exit 0
  fi
  printf '.'; sleep 2
done
echo
echo "服务启动超时，请查看：docker compose logs --tail=100" >&2
exit 1
