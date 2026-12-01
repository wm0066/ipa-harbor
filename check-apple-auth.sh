#!/usr/bin/env bash
# 检测 Apple 的 anisette provisioning 端点是否可用
# 用法：./check-apple-auth.sh          探测一次
#       ./check-apple-auth.sh 20 30    探测 20 次，间隔 30 秒
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

COUNT="${1:-1}"
INTERVAL="${2:-30}"
URL="https://gsa.apple.com/grandSlam/MidService/startMachineProvisioning"

probe() {
  docker exec -u ij369 ipa-harbor sh -c \
    "curl -sk -o /dev/null -w '%{http_code}' -m 15 -X POST $URL \
     -A 'akd/1.0 CFNetwork/811.5.4 Darwin/16.7.0' \
     -H 'Content-Type: text/x-xml-plist' -d ''" 2>/dev/null
}

echo "探测 $URL"
for i in $(seq 1 "$COUNT"); do
  code=$(probe)
  ts=$(date '+%H:%M:%S')
  case "$code" in
    503) echo "[$ts] 第 $i/$COUNT 次：HTTP 503 —— Apple 服务不可用（当前无法登录，稍后重试）" ;;
    200|204) echo "[$ts] 第 $i/$COUNT 次：HTTP $code —— 服务已恢复，可以尝试登录" ;;
    000) echo "[$ts] 第 $i/$COUNT 次：连接失败 —— 检查容器网络出网" ;;
    *) echo "[$ts] 第 $i/$COUNT 次：HTTP $code" ;;
  esac
  [[ $i -lt $COUNT ]] && sleep "$INTERVAL"
done
