#!/usr/bin/env bash
# IPA Harbor 一键部署脚本（源码构建）
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

HTTP_PORT_DEFAULT=3388
green() { printf '\033[32m%s\033[0m\n' "$*"; }
yellow() { printf '\033[33m%s\033[0m\n' "$*"; }
red() { printf '\033[31m%s\033[0m\n' "$*"; }

# ---------- 1. 环境检查 ----------
command -v docker >/dev/null 2>&1 || { red "未安装 Docker，请先安装：https://docs.docker.com/engine/install/"; exit 1; }
docker info >/dev/null 2>&1 || { red "Docker 未运行，或当前用户无权限（可尝试 sudo 或将用户加入 docker 组）"; exit 1; }
if docker compose version >/dev/null 2>&1; then
  DC="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  DC="docker-compose"
else
  red "未找到 docker compose 插件，请安装 docker-compose-plugin"; exit 1
fi

# ---------- 2. 生成 .env ----------
gen_pass() { openssl rand -base64 32 | tr -dc 'A-Za-z0-9' | head -c16; }
gen_pin()  { openssl rand -base64 128 | tr -dc '0-9' | head -c8; }

if [[ ! -f .env ]]; then
  yellow "未发现 .env，正在生成随机密钥…"
  cat > .env <<EOF
# ===== IPA Harbor 环境变量（由 deploy.sh 自动生成）=====
KEYCHAIN_PASSPHRASE=$(gen_pass)
ADMIN_INIT_PIN=$(gen_pin)
JWT_SECRET=$(openssl rand -hex 32)
HTTP_PORT=${HTTP_PORT_DEFAULT}
HTTPS_PORT=3443
ALLOWED_DOMAINS=
ALLOW_LAN_ACCESS=true
IMAGE_NAME=ipa-harbor:latest
EOF
  green "已生成 .env"
else
  green "检测到已有 .env，沿用现有配置"
fi

set -a; . ./.env; set +a
[[ -n "${KEYCHAIN_PASSPHRASE:-}" ]] || { red ".env 中缺少 KEYCHAIN_PASSPHRASE"; exit 1; }
[[ -n "${ADMIN_INIT_PIN:-}" ]] || { red ".env 中缺少 ADMIN_INIT_PIN"; exit 1; }

# ---------- 3. 准备证书目录（可选） ----------
mkdir -p certs data

# ---------- 4. 构建并启动 ----------
green "开始构建镜像（首次约 3-8 分钟，需拉取 node 基础镜像与前端依赖）…"
$DC build

green "启动容器…"
$DC up -d

# ---------- 5. 等待健康检查 ----------
PORT="${HTTP_PORT:-$HTTP_PORT_DEFAULT}"
printf '等待服务就绪'
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    echo; green "服务已就绪"; break
  fi
  printf '.'
  sleep 2
  if [[ $i -eq 60 ]]; then
    echo; red "服务启动超时，请查看日志：$DC logs --tail=100"; exit 1
  fi
done

LAN_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
cat <<EOF

========================================
 IPA Harbor 部署完成
========================================
 本机访问：http://localhost:${PORT}
${LAN_IP:+ 局域网访问：http://${LAN_IP}:${PORT}}
 初始化 PIN：${ADMIN_INIT_PIN}
 （首次打开首页会引导创建管理员账户，请立即修改该 PIN）

 常用命令：
   查看日志：$DC logs -f
   重启：    $DC restart
   停止：    $DC down
   更新：    git pull && $DC up -d --build
========================================
EOF

if [[ -f certs/server.crt && -f certs/server.key ]]; then
  green "检测到 certs/server.crt 与 server.key，内置 HTTPS 端口 ${HTTPS_PORT:-3443} 可用"
else
  yellow "提示：未放置证书，内置 HTTPS 未启用（仅 HTTP 可用，下载 IPA 无需 HTTPS）"
fi

yellow "首次绑定 Apple ID 时 ipatool 需要模拟认证，建议宿主机可用内存 ≥1GB 或配置 ≥2GB swap"
