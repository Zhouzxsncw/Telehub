# TeleHub A ↔ B 协议增量规范 v2.1（云端开发容器 Dev Container + 不可变冻结 + 两级验签）

> **版本**：v2.1（在 `docs/A_B_PROTOCOL_v2.0.md` 基础上增量扩展，向下 100% 兼容 v1.5 / v2.0）  
> **通信端点**：`ws://<EDGE_B_HOST>:8765/control` + B 端容器动态映射的 `code-server` HTTP/WS 端口

---

## 1. 安全隔离红线（开发态 vs 评测/真机态严格分离）

1. **禁止可写开发容器直连真机**：Dev Container 仅用于在线编写代码、上传解压权重、安装依赖与本地自检，**严禁访问真机 Orin 网段（`192.168.123.x`）与宿主机 ZMQ 控制总线**（通过独立 Docker Bridge + 防火墙规则隔离）。
2. **强制不可变冻结（Freeze）**：用户完成开发后点击「冻结版本并提交验证」，B 端必须产出不可变快照（打包 `/workspace` 为只读 `.tar.gz` + `SHA256`；若用户安装了额外依赖，则 `docker commit` 为只读镜像 `frozen_image_id`）。后续所有冒烟验证、云仿真与真机评测**只能加载该冻结快照**；用户在开发容器内继续改代码绝不影响已冻结版本。
3. **两级真机准入门禁**：
   - 第 1 道：`validate` 无头冒烟自检通过 → `verified = true`；
   - 第 2 道：在云端实验室跑通云仿真交互验收 → `sim_verified = true`；
   - 仅当 **两道均通过** 时，Platform A 才允许该策略挂载至物理真机工位（1:1 排他锁）。
4. **单用户磁盘与空闲回收**：建议单用户 `/workspace` 持久卷限额 30~50 GB；Platform A 在 30 分钟无 IDE 代理活动后自动下发 `dev_stop(destroy_volume=false)` 休眠容器并保留磁盘数据。

---

## 2. B 端基础镜像前置要求（预装 `code-server`）

在预置基础镜像（`tongrobot/base:py310-torch2.4-cu121`、`tongrobot/base:onnx-trt`、`tongrobot/base:groot-sonic-v1.1`）中统一预装：
- `code-server`（启动参数：`--bind-addr 0.0.0.0:8080 --auth none --disable-telemetry --disable-workspace-trust /workspace`；认证由 Platform A `/dev-proxy/{container_id}/*` 统一校验 JWT Cookie）；
- 平台模板：初始化 `/workspace` 时自动复制 `tongrobot_vla_sdk.py` 与 `manifest.example.yaml`（若不存在）。

---

## 3. 新增控制通道指令（`/control` 通道增量）

### 3.1 `dev_start` 启动或唤醒开发容器（A → B）
```json
{
  "type": "dev_start",
  "container_id": "dev_u2_a1b2c3",
  "user_id": 2,
  "username": "dev1",
  "image_id": "tongrobot/base:py310-torch2.4-cu121",
  "robot_model": "g1_dex3",
  "gpu_enabled": false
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
    "ide_port": 18081,
    "volume_path": "/data/dev_volumes/dev_u2_a1b2c3"
  }
}
```
- 若失败，返回 `event(dev_error)`（`data: { "container_id": "...", "detail": "..." }`）。

### 3.2 `dev_stop` 休眠或销毁开发容器（A → B）
```json
{
  "type": "dev_stop",
  "container_id": "dev_u2_a1b2c3",
  "destroy_volume": false
}
```
- `destroy_volume = false`：`docker stop` 释放 CPU/GPU，保留持久卷；
- `destroy_volume = true`：`docker rm -f` 并清理持久卷目录。
- **B 端响应 `event(dev_stopped)`**（`data: { "container_id": "...", "destroyed": false }`）。

### 3.3 `dev_freeze` 冻结开发容器为不可变快照（A → B）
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
