# TeleHub B 端 MVP 精简适配清单（云端开发容器 `dev_live` 直连方案）

> **适用范围**：仅针对 **路线 2（用户在云端开发容器内开发/测试 20 GB+ VLA 双模型并直连仿真/真机）**。  
> **零影响原则**：**路线 1（常驻容器 `b-edge-real`，镜像 `mvp/b-edge:sonic-v1.2-slim-bundle-20261211`，`docker-compose.bundle.yml` 默认 SONIC 遥操仿真/真机）保持 100% 原样不变**，已有 `dev_list` / `dev_stop` / `dev_destroy` / `:8770` 网关无需推翻重写。

---

## 一、总体链路（MVP 极简版）

```text
开发者浏览器 (A:3000)
   │  打开 /dev-env/<cid>/ (经 A:8000 -> B:8770 -> 容器:8080 code-server)
   ▼
开发容器 (mvp/g1-dev-base:1.0 · 已挂 GPU · 200 GB /workspace · 外网 pip install)
   ├── 1) telehub check  -> 容器内加载模型+干跑30步 -> 上报 A 生成 DevRuntimeRevision (rev_xxx)
   ├── 2) telehub sim    -> 容器内拉起 :6000 推理服务 -> A 创建云仿真会话 -> 返回网页链接（免选工位）
   └── 3) telehub real   -> 返回网页真机选工位链接 -> 用户选工位点击启动
                               │
                               ▼
A 端在 POST /api/lease (backend="real") 时：
   1. 向 B:8765 发 {"type": "dev_runtime_probe", "container_id": "<cid>", "port": 6000}
   2. B 在 telehub-dev-net 内请求 http://<cid>:6000/health 并回报当前指纹
   3. A 核对 healthy + service_instance_id + code_sha256 + model_version + env_hash + policy_mode + scene_version
      与该 rev_xxx 仿真验收记录 100% 一致后才发放真机租约（否则 409 拒绝）
   4. WebSocket 建连时 A 下发 connect.runtime.kind == "dev_live"，B 代理调用 http://<cid>:6000/step
```

---

## 二、B 端只需改 4 处（按阶段推进）

### 阶段 1：更新开发容器基础镜像与 `dev_start` 参数

#### 1.1 更新 `mvp/g1-dev-base:1.0`（或派生 tag）
在当前基础镜像上补齐 2 个预装项（文件已随本压缩包附带）：
1. **安装 `code-server`**（确保 `/usr/bin/code-server` 在 `$PATH` 中，之前报 `exec: "code-server": executable file not found` 即缺此项）。
2. **预置统一 CLI 与模板**：
   - 将 `sdk/telehub_cli.py` 安装为 `/usr/local/bin/telehub`（`chmod +x /usr/local/bin/telehub`）
   - 将 `sdk/tongrobot_vla_sdk.py` 放到 `/opt/telehub/sdk/tongrobot_vla_sdk.py`（并加入 `PYTHONPATH` 或 `site-packages`）
   - 将 `sdk/START_HERE.md` 与 `sdk/manifest.example.yaml` 放到 `/opt/telehub/templates/`

参考 `Dockerfile` 增量片段：
```dockerfile
FROM mvp/g1-dev-base:1.0

# 1. 安装 code-server
RUN curl -fsSL https://code-server.dev/install.sh | sh

# 2. 预置统一 telehub CLI、SDK 与模板
COPY sdk/telehub_cli.py /usr/local/bin/telehub
COPY sdk/tongrobot_vla_sdk.py /opt/telehub/sdk/tongrobot_vla_sdk.py
COPY sdk/START_HERE.md /opt/telehub/templates/START_HERE.md
COPY sdk/manifest.example.yaml /opt/telehub/templates/manifest.example.yaml
RUN chmod +x /usr/local/bin/telehub && pip install --no-cache-dir pyyaml numpy
ENV PYTHONPATH="/opt/telehub/sdk:${PYTHONPATH}"
```

#### 1.2 调整 B 端 `dev_start` 处理逻辑
A 端调用 `:8765/control` 发送的 `dev_start` 消息体如下（注意新增了 `env` 与 `policy_port` 字段）：
```json
{
  "type": "dev_start",
  "container_id": "dev-u1-a1b2c3d4",
  "user_id": 1,
  "username": "admin",
  "image_id": "mvp/g1-dev-base:1.0",
  "robot_model": "g1_dex3",
  "gpu_enabled": true,
  "access_token": "<hex-token>",
  "policy_port": 6000,
  "env": {
    "TELEHUB_API_URL": "http://10.151.43.59:8000",
    "TELEHUB_WEB_URL": "http://10.151.43.59:3000",
    "TELEHUB_CONTAINER_ID": "dev-u1-a1b2c3d4",
    "TELEHUB_DEV_TOKEN": "<hex-token>",
    "TELEHUB_POLICY_PORT": "6000",
    "TELEHUB_WORKSPACE": "/workspace"
  }
}
```
B 端收到 `dev_start` 需做 4 件事：
1. **放宽 MVP 资源上限 & 透传 GPU**：
   - 当 `gpu_enabled == true` 时，`docker run` 加上 `--gpus all --shm-size=16g`；
   - 放宽内存与 CPU（建议 `--memory 48g` 或 `--memory 64g`、`--cpus 8`~`16`，以便 Pick + Place 双 VLA 模型同时常驻显存与内存）。
2. **注入 `env` 字典**：将请求体中 `env` 的每个 `k=v` 通过 `-e k=v` 传入容器（这样用户在终端直接执行 `telehub check / sim / real` 无需手工配置任何 token 或 URL）。
3. **首次启动初始化 `/workspace` 目录骨架**（幂等，不覆盖用户已有文件）：
   - 创建 `/workspace/code`、`/workspace/models`、`/workspace/scene`；
   - 若不存在 `/workspace/START_HERE.md`，从 `/opt/telehub/templates/START_HERE.md` 复制一份；
   - 若不存在 `/workspace/code/manifest.yaml`，从 `/opt/telehub/templates/manifest.example.yaml` 复制一份。
4. **启动命令**：加入 `--network telehub-dev-net --name <container_id>`，入口运行 `code-server --bind-addr 0.0.0.0:8080 --auth none /workspace`，并在宿主机就绪后回 `event(dev_ready)`（沿用现有格式）。

---

### 阶段 2：网络防火墙微调（允许外网 `pip install` + 访问 A 端 API，严禁访问 Orin）

已更新 `deploy/b-dev-gateway/setup-b-firewall.sh`（随本包附带），核心规则：
1. **放行公网出站**：容器内可直接 `pip install` / 下载 PyTorch CUDA 轮子；
2. **精准放行 Platform A API 端口**：仅允许 `172.28.0.0/16 -> ${PLATFORM_A_IP}:8000`，供容器内 `telehub check / sim / real` 携带 `X-TeleHub-Dev-Token` 上报检查结果和获取仿真/真机链接；
3. **严格拦截所有私网与真机**：`192.168.0.0/16`（含 Orin `192.168.123.0/24`）、`172.16.0.0/12`、`10.0.0.0/8` 全部 `DROP`，防止开发容器越权触碰真机或 B 端控制面。

> **注意**：请将 B 端执行 `dev_runtime_probe` 与云仿真/真机推理代理的进程（或容器）接入 `telehub-dev-net`（或能解析并访问 `http://<container_id>:6000`）。

---

### 阶段 3：新增 `:8765/control` 轻量 RPC `dev_runtime_probe`

当用户在真机页面申请租约（`POST /api/lease` 且 `backend="real"` + `dev_revision_id`）时，A 端会先向 B 端 `:8765/control` 发一次实时探针，确认容器内正在运行的模型与代码**未在仿真通过后被篡改或重启**。

#### A → B 请求
```json
{
  "type": "dev_runtime_probe",
  "container_id": "dev-u1-a1b2c3d4",
  "port": 6000
}
```

#### B 端处理逻辑（约 20 行代码）
在 `telehub-dev-net` 内发起 `GET http://<container_id>:<port>/health`（超时 3s），把容器返回的 JSON 字段透传包进 `event(dev_runtime_probe_resp)` 返回给 A：

#### B → A 响应（容器服务在线）
```json
{
  "type": "event",
  "event": "dev_runtime_probe_resp",
  "data": {
    "healthy": true,
    "container_id": "dev-u1-a1b2c3d4",
    "service_instance_id": "inst_8f3a91c0b2d4",
    "code_sha256": "a1b2c3...",
    "model_version": "mv1_9e8d7c6b5a4f3e2d",
    "env_hash": "e4f5a6...",
    "policy_mode": "vla_with_sonic",
    "entrypoint": "main:DualVLAPolicy",
    "scene_version": "room_vla",
    "slots": {
      "1": {"name": "pick", "prompt": "pick up the chocolate box", "model_dir": "/workspace/models/pick"},
      "2": {"name": "place", "prompt": "place the chocolate box into the tray", "model_dir": "/workspace/models/place"}
    }
  }
}
```

#### B → A 响应（容器未启动服务 / 超时 / 5xx）
```json
{
  "type": "event",
  "event": "dev_runtime_probe_resp",
  "data": {
    "healthy": false,
    "container_id": "dev-u1-a1b2c3d4",
    "detail": "connection refused: http://dev-u1-a1b2c3d4:6000/health"
  }
}
```

> 参考实现可直接看附带的 `backend/tools/mock_b_server.py` 中 `t == "dev_runtime_probe"` 分支。

---

### 阶段 4：`connect.runtime` 支持 `kind == "dev_live"` 直连代理

当会话是开发容器直连模式（无论是云仿真还是真机）时，A 端在 WebSocket 建连的 `connect` 报文里会携带如下 `runtime` 对象（**不走 `code_bundle` 下载，也不走 `docker commit` 镜像拉起**）：

```json
{
  "type": "connect",
  "backend": "sim",
  "session_id": "sim_xxxxxxxxxx",
  "runtime": {
    "kind": "dev_live",
    "container_id": "dev-u1-a1b2c3d4",
    "revision_id": "rev_xxxxxxxxxx",
    "robot_model": "g1_dex3",
    "policy_mode": "vla_with_sonic",
    "entrypoint": "main:DualVLAPolicy",
    "policy_endpoint": "http://dev-u1-a1b2c3d4:6000",
    "service_port": 6000,
    "slots": {
      "1": {"name": "pick", "prompt": "pick up the chocolate box", "model_dir": "/workspace/models/pick"},
      "2": {"name": "place", "prompt": "place the chocolate box into the tray", "model_dir": "/workspace/models/place"}
    },
    "scene_version": "room_vla",
    "expected_fingerprint": {
      "container_id": "dev-u1-a1b2c3d4",
      "service_instance_id": "inst_8f3a91c0b2d4",
      "code_sha256": "a1b2c3...",
      "model_version": "mv1_9e8d7c6b5a4f3e2d",
      "env_hash": "e4f5a6...",
      "policy_mode": "vla_with_sonic",
      "scene_version": "room_vla"
    }
  }
}
```

#### B 端 `dev_live` 运行时接入契约
1. **建连二次核验（尤其真机模式）**：收到 `runtime.kind == "dev_live"` 时，先 `GET {policy_endpoint}/health` 核对 `expected_fingerprint`（`service_instance_id`、`code_sha256`、`model_version`、`env_hash`、`policy_mode`、`scene_version`）。若不匹配则拒绝建连并返回 `error(DEV_RUNTIME_MISMATCH)`。
2. **场景加载（仅 `backend == "sim"`）**：根据 `runtime.scene_version` 加载对应场景（例如 `room_vla` 加载带桌/巧克力盒的 VLA 仿真场景；`default` 加载默认空地；如支持自定义场景目录，可直接读取只读挂载的 `/data/telehub/workspaces/<container_id>/scene/`）。
3. **策略调用协议（容器 `:6000` 由 `telehub_cli.py` 提供，B 端只需做 HTTP Client）**：
   - **切入 VLA / 复位时**：`POST {policy_endpoint}/reset`，请求体 `{"slot": 1}`（或 `2`），返回 `{"ok": true}`。
   - **推理步进（5~30 Hz）**：`POST {policy_endpoint}/step`，请求体：
     ```json
     {
       "obs": {
         "ts": 1730000000.12,
         "q_full": [29个float],
         "dq_full": [29个float],
         "left_hand_q": [7个float],
         "right_hand_q": [7个float],
         "imu_quat": [w, x, y, z],
         "camera_4_jpeg_b64": "<可选: 头部 RGB JPEG base64>"
       },
       "slot": 1,
       "prompt": "pick up the chocolate box",
       "cmd_vel": [0.0, 0.0, 0.0]
     }
     ```
   - **容器返回（`vla_with_sonic` 模式）**：
     ```json
     {
       "ok": true,
       "policy_mode": "vla_with_sonic",
       "slot": 1,
       "latency_ms": 42.5,
       "action": {
         "motion_token": [64个float],
         "left_hand_joints": [7个float],
         "right_hand_joints": [7个float]
       }
     }
     ```
     （`custom_wbc` 模式返回 `action: {q_des[29], kp[29], kd[29], left_hand_joints, right_hand_joints}`。）
4. **安全兜底（Safety Proxy，与路线 1 复用）**：
   - 调用 `/step` 超时（建议 `500 ms`）、返回 `NaN`/`Inf` 或 HTTP 非 200 时，B 端立刻平滑切回 SONIC 原地站立，严禁把非法指令下发给真机 Orin；
   - 手柄切槽位（如 `1=Pick` / `2=Place` / `3=SONIC 遥操`）时，仅改变传给 `/step` 的 `slot`（两个模型常驻容器显存，毫秒切换、无需重启）。

---

## 三、联调验收步骤（给 B 端自测 + 与 A 端联调）

1. **阶段 1+2 验通（容器与网关）**：
   - 在 A 端网页「资产与策略 → 云端开发容器」新建容器（勾选 GPU），确认 IDE 打开正常且终端 `nvidia-smi` 可见 4090、`which telehub` 存在、`env | grep TELEHUB_` 有值；
   - 容器内 `pip install --version` 与访问外网 PyPI 正常；`curl -s ${TELEHUB_API_URL}/health` 返回 ok；`ping -c 1 192.168.123.164` 被防火墙阻断（超时/不可达）。
2. **阶段 3 验通（实时探针）**：
   - 容器内执行 `telehub check` 成功生成 `rev_xxx`；再执行 `telehub sim` 拉起 `:6000`；
   - B 端 `:8765/control` 收到 `{"type":"dev_runtime_probe","container_id":"<cid>","port":6000}` 能返回 `healthy: true` 及完整指纹。
3. **阶段 4 验通（云仿真 → 真机闭环 + 防篡改测试）**：
   - 点击 `telehub sim` 打印的链接完成云仿真并确认验收；
   - 在容器内执行 `telehub real`，打开链接选工位点启动 → 正常通过实时探针进入真机链路；
   - **防篡改必测**：改动 `/workspace/code/main.py` 里任意 1 个字符后直接点真机启动 → A 端应立刻拦截并提示 `DEV_RUNTIME_MISMATCH`。

---

## 四、本压缩包内随附文件清单

| 路径 | 用途 |
|---|---|
| `docs/B_MVP_DEV_LIVE_CHECKLIST.md` | 本文档（B 端 MVP 精简适配清单） |
| `sdk/telehub_cli.py` | 统一 CLI（安装到基础镜像 `/usr/local/bin/telehub`） |
| `sdk/tongrobot_vla_sdk.py` | 平台策略 SDK 基类（预装到基础镜像） |
| `sdk/START_HERE.md` | 开发者进入容器首屏极简上手指南 |
| `sdk/manifest.example.yaml` | 支持 Pick + Place 双槽位的 manifest 模板 |
| `deploy/b-dev-gateway/setup-b-firewall.sh` | 更新后的 B 端防火墙脚本（放行外网 pip + A:8000，阻断 Orin） |
| `deploy/b-dev-gateway/nginx.conf` | 单网关 `:8770` 零拷贝流式反代配置 |
| `deploy/b-dev-gateway/docker-compose.yml` | `:8770` 网关 compose 配置 |
| `backend/tools/mock_b_server.py` | `dev_runtime_probe` 与 `dev_start` 参考实现 |
