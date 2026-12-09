# TeleHub A ↔ B 协议增量规范 v2.1（云端开发容器单网关 :8770 + 不可变冻结 + 孤儿对账）

> **版本**：v2.1-gateway（在 `docs/A_B_PROTOCOL_v2.0.md` 基础上增量扩展，向下 100% 兼容 v1.5 / v2.0）  
> **通信端点**：`ws://<EDGE_B_HOST>:8765/control` + B 端统一开发容器网关 `http://<EDGE_B_HOST>:8770/dev-env/<container_id>/*`  
> **配套部署配置**：`deploy/nginx-platform-a.conf`、`deploy/b-dev-gateway/nginx.conf`、`deploy/b-dev-gateway/docker-compose.yml`、`deploy/b-dev-gateway/setup-b-firewall.sh`

---

## 1. 安全隔离红线（开发态 vs 评测/真机态严格分离）

1. **方案 B 单网关内部路由（零端口池）**：所有用户开发容器挂在 B 端独立 Docker 桥接网络 `telehub-dev-net`（`172.28.0.0/16`），**严禁映射宿主机随机端口**，统一经 B 端单一网关 `:8770` 按路径 `/dev-env/<container_id>/*` 动态转发至 `http://<container_id>:8080`；A 端通过 Nginx `auth_request`（`/api/dev-containers/_auth`）或 FastAPI 全流式反代零拷贝透传 **20 GB+ VLA 权重** 并注入 `X-TeleHub-Dev-Token`。
2. **默认 CPU-only + 严格配额 + 防火墙隔离**：
   - 开发容器强制不挂载 `--gpus`（保护真机 4090 显存不被 OOM 拖垮），启动参数强制 `--cpus=2.0 --memory=8g --pids-limit=256 --security-opt=no-new-privileges:true` 与标签 `--label telehub.managed=true`。
   - 双层并发配额：单用户最多 `1` 运行中 / `2` 总数（含休眠），单台 B 节点全局最多 `3` 运行中。
   - 通过 `DOCKER-USER` 防火墙拦截 `telehub-dev-net` 访问真机 Orin 网段（`192.168.123.0/24`）及全部私网段（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`）与 `:8765`/`:5561`。
3. **强制不可变冻结（Freeze）**：点击「冻结版本并提交验证」后，B 端打包 `/workspace` 为只读 `.tar.gz` + `SHA256`（含新增依赖则 `docker commit` 为只读 `frozen_image_id`），后续冒烟、云仿真与真机仅加载不可变快照。
4. **两级真机准入门禁**：Stage 1 `validate` 冒烟（`verified=true`）**且** Stage 2 云端实验室云仿真（`sim_verified=true`）均通过后方允许申请真机 1:1 排他锁。
5. **100 GB 磁盘配额与三层自动回收**：单卷 `/data/telehub/workspaces/<id>` 上限 **100 GB**（超 90 GB 前端黄牌告警，超 100 GB 拦截冻结）；同时挂载只读 `/data/telehub/shared_cache:/opt/shared_cache:ro`。A 端后台定时巡检：**30 分钟空闲自动 `dev_stop`** + **7 天 `STOPPED` 自动 `dev_destroy`** + **每 5 分钟及启动时 `dev_list` 孤儿容器对账强清**。

---

## 2. B 端基础镜像前置要求（基于 `mvp/g1-dev-base:1.0`）

B 端内置 2 套镜像：`mvp/b-edge:sonic-v1.2`（39 GB，路线 1 常驻遥操专用，严禁路线 2 写入）与 `mvp/g1-dev-base:1.0`（1.03 GB，路线 2 官方开发者基础镜像）。
面向路线 2 云端开发容器启动时，在 `mvp/g1-dev-base:1.0` 上预装或挂载：
- `code-server`（启动参数：`--bind-addr 0.0.0.0:8080 --auth none --disable-telemetry --disable-workspace-trust /workspace`；鉴权由 A 端 `/api/dev-containers/_auth` + B 端 `:8770` 网关校验 `X-TeleHub-Dev-Token` 共同保障，容器不暴露宿主机端口且网页 `<iframe>` 零二次密码弹窗）；
- 平台模板：初始化 `/workspace` 时自动复制 `tongrobot_vla_sdk.py` 与 `manifest.example.yaml`（若不存在）；
- 用户在开发容器内基于 `mvp/g1-dev-base:1.0` 自行 `pip install` 所需依赖（如 `torch` / `onnxruntime` / `transformers`），冻结时 `docker commit` 为只读 `frozen_image_id`。

---

## 3. 新增控制通道指令（`/control` 通道增量）

### 3.1 `dev_start` 启动或唤醒开发容器（A → B）
```json
{
  "type": "dev_start",
  "container_id": "dev_u2_a1b2c3",
  "user_id": 2,
  "username": "dev1",
  "image_id": "mvp/g1-dev-base:1.0",
  "robot_model": "g1_dex3",
  "gpu_enabled": false,
  "access_token": "<32-hex-random-token>"
}
```
- **B 端响应 `event(dev_ready)`**：
```json
{
  "type": "event",
  "event": "dev_ready",
  "ts": 1796630500.12,
  "data": {
    "container_id": "dev_u2_a1b2c3",
    "route_path": "/dev-env/dev_u2_a1b2c3/",
    "access_token": "<32-hex-random-token>",
    "disk_used_mb": 512,
    "volume_path": "/data/telehub/workspaces/dev_u2_a1b2c3"
  }
}
```
- 若失败，返回 `event(dev_error)`（`data: { "container_id": "...", "detail": "..." }`）。

### 3.2 `dev_stop` 休眠开发容器（保留卷，A → B）
```json
{
  "type": "dev_stop",
  "container_id": "dev_u2_a1b2c3"
}
```
- 执行 `docker stop`，释放 CPU/内存与运行并发名额，保留 `/data/telehub/workspaces/<id>`；回 `event(dev_stopped)`（`data: { "container_id": "...", "destroyed": false }`）。

### 3.3 `dev_destroy` 彻底销毁开发容器与持久卷（A → B）
```json
{
  "type": "dev_destroy",
  "container_id": "dev_u2_a1b2c3"
}
```
- 幂等执行 `docker rm -f <container_id>` 并彻底清理 `/data/telehub/workspaces/<container_id>`；回 `event(dev_destroyed)`（`data: { "container_id": "...", "destroyed": true }`）。

### 3.4 `dev_list` 孤儿容器对账与磁盘查询（A → B）
```json
{ "type": "dev_list" }
```
- B 端查询所有带 `--label telehub.managed=true` 的容器状态与磁盘占用（`du -sm`），回 `event(dev_list_resp)`：
```json
{
  "type": "event",
  "event": "dev_list_resp",
  "ts": 1796630520.0,
  "data": {
    "containers": [
      { "container_id": "dev_u2_a1b2c3", "status": "RUNNING", "disk_used_mb": 20480 }
    ]
  }
}
```

### 3.5 `dev_freeze` 冻结开发容器为不可变快照（A → B）
```json
{
  "type": "dev_freeze",
  "container_id": "dev_u2_a1b2c3",
  "artifact_name": "cup-grasp-vla",
  "entrypoint": "main:ExampleMyVLAPolicy",
  "policy_mode": "vla_with_sonic",
  "robot_model": "g1_dex3"
}
```
- **B 端执行**：
  1. 打包 `/workspace` 为只读 `.tar.gz` 并计算 `sha256`（上传或暴露可读 `bundle_url`）；
  2. 若检测到容器内安装了新的 Python/系统依赖，执行 `docker commit` 生成只读镜像标签（如 `telehub-frozen/dev_u2_a1b2c3:<sha256[:12]>`），否则 `frozen_image_id` 可返回 `null`（复用原基础镜像，避免磁盘膨胀）；
  3. 建议 B 端定期清理超过配额的历史冻结镜像。
- **B 端响应 `event(dev_frozen)`**：
```json
{
  "type": "event",
  "event": "dev_frozen",
  "ts": 1796630560.45,
  "data": {
    "container_id": "dev_u2_a1b2c3",
    "sha256": "<64-hex>",
    "frozen_image_id": "telehub-frozen/dev_u2_a1b2c3:9f8a7b6c5d4e",
    "bundle_url": "http://10.151.46.187:8765/frozen/9f8a7b6c...tar.gz"
  }
}
```
- Platform A 收到 `dev_frozen` 后自动生成不可变 `PolicyArtifact(source_type="dev_freeze")` 并**立即下发 v2.0 `validate` 无头冒烟验签**。

---

## 4. `validate` 与 `connect.runtime` 兼容性说明
- v2.1 起，`code_bundle.url` 与 `scene_bundle.url` 同时支持 `.zip` 与 `.tar.gz` / `.tgz`（B 端按扩展名/魔数解包）；
- 若冻结快照包含 `frozen_image_id`，A 端在 `connect.runtime.image_id` 中自动填入 `frozen_image_id`（而非基础镜像），确保云仿真与真机加载完全一致的不可变环境；
- `policy_mode` 支持：`vla_with_sonic` | `custom_wbc` | `vla_with_custom_wbc`。
