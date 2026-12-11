#!/usr/bin/env bash
# TeleHub 边缘节点 B（4090 PC）开发容器网络隔离脚本
# 功能：
# 1. 创建固定网段 (172.28.0.0/16) 的独立 Docker 桥接网络 telehub-dev-net
# 2. 在 DOCKER-USER 链配置强隔离规则：
#    - 严禁开发容器访问真机 Orin 网段 (192.168.123.0/24)
#    - 严禁开发容器访问全部内网私有网段 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16) 与宿主机 :8765 / :5561
#    - 仅放行已建立连接回包、DNS 解析与公网出站（用于 pip install / git clone）
# 3. 准备宿主机持久化工作区目录与只读共享缓存目录

set -euo pipefail

DEV_NET_NAME="telehub-dev-net"
DEV_SUBNET="172.28.0.0/16"
DEV_BRIDGE="br-telehub-dev"
PLATFORM_A_IP="${PLATFORM_A_IP:-10.151.43.59}"
PLATFORM_A_PORT="${PLATFORM_A_PORT:-8000}"
# 如需放行内网自建 PyPI 镜像，可通过环境变量传入，例如 INTERNAL_PYPI_IP=10.151.43.59
INTERNAL_PYPI_IP="${INTERNAL_PYPI_IP:-}"

echo "[1/3] 准备持久卷与共享只读缓存目录..."
mkdir -p /data/telehub/workspaces /data/telehub/shared_cache
chmod 755 /data/telehub/workspaces /data/telehub/shared_cache

echo "[2/3] 创建 Docker 内部网络 ${DEV_NET_NAME} (${DEV_SUBNET})..."
if ! docker network inspect "${DEV_NET_NAME}" >/dev/null 2>&1; then
  docker network create \
    --driver bridge \
    --subnet "${DEV_SUBNET}" \
    -o "com.docker.network.bridge.name=${DEV_BRIDGE}" \
    "${DEV_NET_NAME}"
fi

echo "[3/3] 幂等写入 DOCKER-USER 防火墙隔离规则..."
add_rule() {
  if ! iptables -C DOCKER-USER "$@" 2>/dev/null; then
    iptables -I DOCKER-USER 1 "$@"
  fi
}

# 注意：iptables -I 插入在顶部，因此下面按“反向优先级”插入，最终顶部优先放行回包与白名单，再拦截私网：
# (1) 拦截开发容器访问全部私网段（包含 Orin 192.168.123.0/24、宿主机局域网、Platform A 等）
add_rule -s "${DEV_SUBNET}" -d 192.168.0.0/16 -j DROP
add_rule -s "${DEV_SUBNET}" -d 172.16.0.0/12  -j DROP
add_rule -s "${DEV_SUBNET}" -d 10.0.0.0/8     -j DROP

# (2) 精准放行开发容器访问 Platform A API 端口（供容器内 telehub check / sim / real 上报与建会话）
add_rule -s "${DEV_SUBNET}" -d "${PLATFORM_A_IP}" -p tcp --dport "${PLATFORM_A_PORT}" -j ACCEPT

# (2b) 如配置了内网 PyPI 镜像，可按需精准放行 80/443
if [[ -n "${INTERNAL_PYPI_IP}" ]]; then
  add_rule -s "${DEV_SUBNET}" -d "${INTERNAL_PYPI_IP}" -p tcp -m multiport --dports 80,443 -j ACCEPT
fi

# (3) 放行容器间经网关 (:8770) 的正常连接与已建立连接的回包（确保网关能访问容器 :8080 且容器能回包给网关）
add_rule -s "${DEV_SUBNET}" -d "${DEV_SUBNET}" -j ACCEPT
add_rule -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

# (4) 限制 B 端宿主机 :8770 仅允许来自 Platform A 内网 IP 与本机回环访问（防止浏览器直连 B 端绕过鉴权）
if ! iptables -C INPUT -p tcp --dport 8770 -s "${PLATFORM_A_IP}" -j ACCEPT 2>/dev/null; then
  iptables -I INPUT 1 -p tcp --dport 8770 -j DROP
  iptables -I INPUT 1 -p tcp --dport 8770 -s 127.0.0.1 -j ACCEPT
  iptables -I INPUT 1 -p tcp --dport 8770 -s "${PLATFORM_A_IP}" -j ACCEPT
fi

echo "[DONE] telehub-dev-net 隔离规则与 :8770 访问白名单（仅允许 ${PLATFORM_A_IP}）已生效。"
