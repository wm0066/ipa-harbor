#!/usr/bin/env bash
# 备份 IPA Harbor 的关键状态 + 部署配置，产出一个可整体恢复的小包
# 用法：./backup.sh               备份状态（不含 IPA 文件，约几百 KB）
#       ./backup.sh --with-ipa    连 IPA 文件一起备份（可能很大）
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

WITH_IPA=0
[[ "${1:-}" == "--with-ipa" ]] && WITH_IPA=1

TS=$(date +%Y%m%d-%H%M%S)
OUTDIR="backups"
OUT="$OUTDIR/ipa-harbor-$TS.tar.gz"
mkdir -p "$OUTDIR"

[[ -d data ]] || { echo "错误：未找到 data/ 目录" >&2; exit 1; }

# 1. 一致性：数据库用 sqlite 在线备份更安全，这里先停容器保证一致
WAS_RUNNING=0
if docker compose ps --status running --quiet 2>/dev/null | grep -q .; then
  WAS_RUNNING=1
  echo "暂停容器以保证数据一致…"
  docker compose stop >/dev/null 2>&1
fi

# 2. 组装临时目录
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/deploy" "$STAGE/state"

# 部署配置（含 .env，KEYCHAIN_PASSPHRASE 必须与 anisette 缓存一致）
for f in .env docker-compose.yml docker-compose.official.yml Dockerfile .dockerignore \
         deploy.sh backup.sh restore.sh check-apple-auth.sh 部署说明.md; do
  [[ -f "$f" ]] && cp -a "$f" "$STAGE/deploy/"
done

# 关键状态
cp -a data/users.db "$STAGE/state/" 2>/dev/null || true
[[ -d data/.ipatool ]] && cp -a data/.ipatool "$STAGE/state/"
# 多 Apple ID：各账号的会话目录与激活状态
[[ -d data/accounts ]] && cp -a data/accounts "$STAGE/state/"
[[ -f data/.active-apple-account.json ]] && cp -a data/.active-apple-account.json "$STAGE/state/"

if [[ "$WITH_IPA" -eq 1 ]]; then
  echo "包含 IPA 文件…"
  find data -maxdepth 2 -name '*.ipa' -exec cp -a {} "$STAGE/state/" \; 2>/dev/null || true
fi

# 3. 打包（仅 root 可读，内含 Apple ID 会话）
# 排除模拟器缓存（约 100MB，可自动重建）
tar czf "$OUT" --exclude='./state/.cache' --exclude='./state/accounts/*/.cache' -C "$STAGE" .
chmod 600 "$OUT"

[[ "$WAS_RUNNING" -eq 1 ]] && { echo "恢复容器…"; docker compose start >/dev/null 2>&1; }

SIZE=$(du -h "$OUT" | cut -f1)
cat <<EOF

备份完成：$OUT  ($SIZE)

包含：
  deploy/  .env、compose、Dockerfile、脚本、部署说明
  state/   users.db（管理员与设置）、.ipatool（默认账号会话 + anisette 缓存）、
           accounts/（其他 Apple ID 的独立会话目录）、.active-apple-account.json
  $( [[ "$WITH_IPA" -eq 1 ]] && echo "IPA 文件" || echo "不含 IPA 文件（IPA 可从 App Store 重新下载）" )

恢复：./restore.sh $OUT
注意：该文件含 Apple ID 会话凭据，权限已设为 600，不要提交到 git 或外传。
EOF
