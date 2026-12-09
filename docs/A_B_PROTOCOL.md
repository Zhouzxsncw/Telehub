# A↔B 接口总契约协议（当前版本：v2.1）

> **文档维护规则**：本文件为平台服务器 A（Platform A）↔ 边缘算力节点 B（`edge-executor`）的**当前全量总契约（Single Source of Truth）**，汇总 v1.2 ~ v2.1 全部协议、事件、安全红线与部署前提，**100% 向下兼容**旧版纯遥操会话。  
> 后续所有新增或修改统一同步至本文档；每次对外发给同事联调的迭代变更，仍按版本号单独输出增量文档（如 `A_B_PROTOCOL_v2.0.md`、`A_B_PROTOCOL_v2.1.md`）。  
> **关联文档**：
> - 运维守护与仿真重启接口（`:5561` Watchdog）：[B_SUPERVISOR_CONTRACT.md](./B_SUPERVISOR_CONTRACT.md)
> - 策略开发标准 SDK：`sdk/tongrobot_vla_sdk.py`

### 版本演进记录

| 版本 | 增量文档 | 主要内容 |
| :--- | :--- | :--- |
| **v1.2** | [A_B_PROTOCOL_v1.2.md](./A_B_PROTOCOL_v1.2.md) | `session_id` 全局隔离、5 Hz `heartbeat`/`heartbeat_ack` 测 RTT、10 Hz SONIC `teleop`、`motion` 上肢挥手回放与 0.5 s 插值互锁、`reset` 仿真复位、`stop` 与 `estop` 分级、20 Hz 29/17 关节 `state`、独立 Binary `/video` 通道 |
| **v1.3** | [A_B_PROTOCOL_v1.3.md](./A_B_PROTOCOL_v1.3.md) | `/video` 双相机（`cam=camera_4` 第一人称 + `cam=camera_third` 第三视角）、显式放绳/挂绳 `harness` 与 `event(harness_state)`、`status.harness_enabled` |
| **v1.4** | [A_B_PROTOCOL_v1.4.md](./A_B_PROTOCOL_v1.4.md) | 上肢右肘增量遥操 `arm_teleop`（手柄十字键 / 键盘方向键）、0.5 s 断流保持、与 `motion` 互锁、`status.arm_teleop_supported`、真机 `ramp_confirm` / `reset_estop` 与 `state.tele` / `state.phase` |
| **v1.5** | [A_B_PROTOCOL_v1.5.md](./A_B_PROTOCOL_v1.5.md) | SONIC `LocomotionModeId 0..26`、`connect.profile`（`safe`/`full`）与 `upper_body_pose`（`relaxed`/`default` 防甩臂）、深蹲无级调高 `height`、`kit_wave_gentle` / `kit_wave_high` 真机平滑挥手资产、`teleop_mode_rejected`、分阶段心跳超时（3.0 s / 30.0 s） |
| **v2.0** | [A_B_PROTOCOL_v2.0.md](./A_B_PROTOCOL_v2.0.md) | BYOC 策略包上传与 `--network=none` 无外网沙盒隔离、3 种控制模式（`vla_with_sonic` / `custom_wbc` / `vla_with_custom_wbc`）、`validate` 无头冒烟验签与 `log` 实时日志流、`connect.runtime` 挂载、`switch_control` 会话内 VLA ↔ Teleop 热切换与 500 ms 超时安全兜底 |
| **v2.1** | [A_B_PROTOCOL_v2.1.md](./A_B_PROTOCOL_v2.1.md) | 云端开发容器（Dev Container）全生命周期协议（`dev_start` / `dev_stop` / `dev_freeze`）、嵌入式 `code-server` 与 A 端鉴权反向代理 `/dev-proxy/{container_id}/*`、不可变冻结镜像（`frozen_image_id`）、`.zip` + `.tar.gz`/`.tgz` 双格式资产包、两级真机准入门禁（Stage 1 冒烟 `verified` + Stage 2 云仿真 `sim_verified`） |

---

## 0. 架构、传输通道与资源隔离总口径

```text
[用户浏览器] ──(局域网 HTTP/WS)──▶ [平台服务器 A (FastAPI :8000 + MediaMTX :8889)]
                                          │
                                          ├── /ws/control        ──(有线透传/注参)──▶ [边缘节点 B (:8765/control)]
                                          ├── /ws/video          ──(有线透传)───────▶ [边缘节点 B (:8765/video)]
                                          ├── /ws/validations/*  ──(A↔B validate)───▶ [边缘节点 B (:8765/control)]
                                          ├── /dev-env/{id}/*    ──(Nginx/流式反代)─▶ [边缘节点 B 单网关 (:8770) ─▶ telehub-dev-net 容器 :8080]
                                          ├── Watchdog/Supervisor──(HTTP :5561)─────▶ [边缘节点 B (:5561)]
                                          └── 全景摄像头 S ────────(直连 A)──────────▶ [MediaMTX WHEP]
                                                                                           │
                                          [边缘节点 B (4090 PC)] ──(ZMQ WiFi ≤20ms)──────▶ [真机 G1 Orin C]
```

### 0.1 传输通道规范

1. **主控与编排通道**：`ws://<B_IP>:8765/control` — UTF-8 JSON 文本帧，单帧上限 **256 KB**（验签日志及大报文可至 512 KB）。会话内控制消息均带 `session_id`，与当前活跃会话不匹配的消息直接丢弃。
2. **视频通道**：`ws://<B_IP>:8765/video?session_id=<SID>&cam=<CAM>` — 纯 **Binary 帧**，**10 Hz**：
   - 二进制帧格式：`[0..7]` IEEE 754 `float64` **大端序（Big-Endian, `>d`）** B 端 Unix 秒级时间戳 `ts`，`[8..N]` 裸 JPEG 字节流。
   - `cam` 取值：`camera_4`（第一人称，`sim` 虚拟相机 / `real` 头部相机，缺省默认）、`camera_third`（第三视角，**仅 `sim` 有源**）。
   - 每路相机独立建立 WS 连接；同一 `cam` 同时仅允许 1 个连接（重复连入收 `video_busy` 后断开），不同 `cam` 互不影响。
   - 降级兼容：若暂未拆 `/video`，可在 `/control` 发 `{"type":"video","session_id":"...","ts":...,"jpeg_b64":"..."}`（限 `≤ 640×360`、画质 `60–70%`、队列深度 `1` 丢旧帧，严禁阻塞心跳）。
3. **云端开发容器 IDE 通道（方案 B 单网关 `:8770`，支持 20 GB+ 零拷贝流式上传）**：所有用户容器运行在 B 端 `telehub-dev-net` 内网，**不暴露宿主机随机端口**；浏览器统一经 A 端 `/dev-env/{container_id}/*`（Nginx `auth_request` `/api/dev-containers/_auth` 或 FastAPI 全流式反代，校验 JWT 与容器归属权并注入 `X-TeleHub-Dev-Token`）转发至 B 端单一网关 `:8770/dev-env/{container_id}/*`。
4. **运维与看门狗通道**：`http://<B_IP>:5561` — 详见 [B_SUPERVISOR_CONTRACT.md](./B_SUPERVISOR_CONTRACT.md)（`/heartbeat`、`/service/status`、`/service/restart`）。

### 0.2 协议透传与双层并发原则

- **协议透传红线**：`浏览器 ↔ A ↔ B` 控制面直接复用本协议扁平 JSON，A 不做字段重命名。A 负责统一用户鉴权、两级并发调度、在 `backend="real"` 自动注入 Orin `host`、在挂载策略/场景时自动注入 `connect.runtime`、以及浏览器断连时自动补发 `stop` 并释放租约。
- **双层并发架构（Platform A）**：
  - **Layer 1（云仿真池 `sim_sessions`）**：允许并发（默认轻量级 3 路 / 重负载 1 路），不占用真机互斥锁；
  - **Layer 2（物理真机工位 `station_leases`）**：严格 1:1 排他互斥锁，受双阶段门禁（Stage 1 `verified` + Stage 2 `sim_verified`）与工位运维状态（`READY` / `PENDING_RESET`）保护。
- **单实例互斥（B 端）**：单套真机/执行器同一时刻仅服务 1 个活跃 `/control` 遥操/评测会话；重复连接收到 `event(busy){holder_session_id, holder_remote, latched}` 后被断开。`validate` 与 `dev_*` 控制指令可由 B 端独立协程/容器调度处理。
- **时钟与 RTT**：所有 `ts` 为 Unix 秒（float），不强依赖两端时钟同步；RTT 统一由 `heartbeat.a_ts` ↔ `heartbeat_ack` 计算（`now - a_ts`）。浏览器端必须在 **Web Worker** 中以 **5 Hz（200 ms）** 驱动心跳，防止切后台定时器节流导致误断连。

### 0.3 B 端实际内置镜像（共 2 套，路线 1 与路线 2 严格解耦）

| `image_id` | 体积 / 算力 | 定位与环境说明 |
| :--- | :--- | :--- |
| `mvp/g1-dev-base:1.0` | 1.03 GB · CPU-only | **路线 2 官方唯一基础镜像**：Python 3.11 + MuJoCo + TongRobot 桥/仿真 + `tongrobot` SDK + `unitree_sdk2py`（不含 `torch`/`onnxruntime`/`opencv`/真机链路）。用户基于此镜像在云端开发容器内自行构建适配自己代码的依赖环境，再经 `dev_freeze` 产出只读 `frozen_image_id`。 |
| `mvp/b-edge:sonic-v1.2` | 39 GB · GPU | **路线 1 常驻遥操专用镜像（系统托管，禁止路线 2 写入）**：内置完整 SONIC WBC + MuJoCo + 真机 Orin 桥，仅用于默认仿真/真机遥操体验，不含用户 VLA。 |

> **`code-server` 启动约定**：`--bind-addr 0.0.0.0:8080 --auth none --disable-telemetry --disable-workspace-trust /workspace`（认证由 A 端 `/dev-proxy/{container_id}/*` 统一把关）；初始化 `/workspace` 时若缺失，自动拷贝 `tongrobot_vla_sdk.py` 与 `manifest.example.yaml`。

---

## 1. 消息交互总表

| 方向 | 通道 | `type` | 频率 | 用途 | 版本 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| A → B | `/control` | `connect` | 事件 | 建立会话（含 `profile` / `upper_body_pose` / `runtime`） | v1.2 / v1.5 / **v2.0 / v2.1** |
| A → B | `/control` | `heartbeat` | **5 Hz** | 存活证明 + RTT 测算（**建连即发**） | v1.2 |
| A → B | `/control` | `harness` | 事件 | 仅 `sim`：显式放绳（`enabled:false`）/ 挂绳（`enabled:true`） | v1.3 |
| A → B | `/control` | `teleop` | **10 Hz** | SONIC 下肢运动（`mode 0..26` + `height` 深蹲调高） | v1.2 / **v1.5** |
| A → B | `/control` | `arm_teleop` | **10 Hz** | 仅 `sim`：上肢右肘增量遥操（非零或松键补零帧发送） | v1.4 |
| A → B | `/control` | `motion` | 事件 | 上肢轨迹回放 `play`/`cancel`（`kit_wave_gentle` / `kit_wave_high`） | v1.2 / **v1.5** |
| A → B | `/control` | `switch_control` | 事件 | 会话内热切换控制权（`teleop` ↔ `vla`，支持语言 `prompt`） | **v2.0** |
| A → B | `/control` | `validate` | 事件 | 触发 `--network=none` 无头 MuJoCo 冒烟验签 | **v2.0 / v2.1** |
| A → B | `/control` | `dev_start` | 事件 | 创建或唤醒用户云端开发容器（`telehub-dev-net`，CPU-only） | **v2.1** |
| A → B | `/control` | `dev_stop` | 事件 | 休眠开发容器（`docker stop`，保留 100 GB `/workspace` 卷） | **v2.1** |
| A → B | `/control` | `dev_destroy` | 事件 | 彻底销毁开发容器与 `/workspace` 持久卷（幂等） | **v2.1** |
| A → B | `/control` | `dev_list` | 周期 | 5 分钟及启动时查询所有 `telehub.managed=true` 容器做孤儿对账与磁盘同步 | **v2.1** |
| A → B | `/control` | `dev_freeze` | 事件 | 冻结 `/workspace` 为不可变快照（`.tar.gz` + `SHA256` + 可选 `frozen_image_id`） | **v2.1** |
| A → B | `/control` | `ramp_confirm` | 事件 | 仅 `real`：`phase=="wait_confirm"` 时人工现场确认进入 RL | v1.4 |
| A → B | `/control` | `reset_estop` | 事件 | 仅 `real`：人工确认后复位桥急停锁存 | v1.4 |
| A → B | `/control` | `reset` | 事件 | 仅 `sim`：MuJoCo `mj_resetData` 复位位姿（自动挂绳） | v1.2 |
| A → B | `/control` | `stop` | 事件 | **正常结束**：平滑减速回零站稳、取消 `motion`、自动挂绳（**不锁存**） | v1.2 |
| A → B | `/control` | `estop` | 事件 | **物理急停**：立刻中止并切阻尼（`kp=0, kd=8`）、自动挂绳、置 `latched=true` | v1.2 |
| A → B | `/control` | `status` | 按需 | 查询会话、锁存、绳状态、档位能力与可用挥手片段 | v1.2 / **v1.5** |
| B → A | `/control` | `heartbeat_ack` | 应答 | 原样回带 `seq`、`a_ts` 并附 `b_ts` | v1.2 |
| B → A | `/control` | `state` | **20 Hz** | 29/17 关节 `q/dq` + `base` + `imu` + `tele` 门禁指标 + `phase` | v1.2 / v1.4 |
| B → A | `/control` | `log` | 实时流 | 验签任务（`job_id`）或运行会话（`session_id`）的容器 stdout/stderr 日志 | **v2.0** |
| B → A | `/control` | `event` | 事件 | 生命周期 / `policy_live` / 绳 / 动作 / 真机阶段 / 验签 / VLA / Dev 容器 / 安全 | v1.2 ~ **v2.1** |
| B → A | `/control` | `status` | 应答 | 回复 `status` 查询与能力声明 | v1.2 / **v1.5** |
| B → A | `/video` | *(Binary)* | **10 Hz** | `[8B float64 BE ts] + [raw JPEG]`（`cam=camera_4` / `camera_third`） | v1.2 / v1.3 |

---

## 2. A → B 消息详解

### 2.1 `connect`（v1.2 / v1.5 / v2.0 / v2.1）

```json
{
  "type": "connect",
  "session_id": "real_a1b2c3d4",
  "mode": "teleop",
  "backend": "sim",
  "host": "192.168.123.164",
  "reset_sim": true,
  "record": false,
  "profile": "safe",
  "upper_body_pose": "relaxed",
  "runtime": {
    "robot_model": "g1_dex3",
    "image_id": "telehub-frozen/dev_u2_a1b2c3:9f8a7b6c5d4e",
    "policy_mode": "vla_with_sonic",
    "code_bundle": {
      "url": "http://10.151.43.59:8000/files/policies/<sha256>.tar.gz",
      "sha256": "<64-hex>",
      "entrypoint": "main:ExampleMyVLAPolicy"
    },
    "scene_bundle": {
      "url": "http://10.151.43.59:8000/files/scenes/<sha256>.tar.gz",
      "sha256": "<64-hex>"
    }
  }
}
```

- `mode`：`"observe"`（只看）| `"auto"`（自主站立演示）| `"teleop"`（遥操 / 含 VLA 热切换）。
- `backend`：`"sim"`（B 本机仿真）| `"real"`（Orin 真机，`host` 必填，A 自动注入）。**`real` 建连时 B 须自动停止本机 `sim` 栈**并回 `event(sim_stack_stopped)`。
- `reset_sim`：默认 `true`，仅 `sim` 生效，建连前自动复位并挂绳。断链或 `latched=true` 后须用**新 `session_id`** 重新 `connect` 解锁。
- `profile`（v1.5，可选，默认 `"safe"`）：`"safe"` | `"full"`。
  - **`backend="real"` 强制锁定 `"safe"`**（忽略外部传入的 `"full"`，不允许关闭倾斜保护，不允许跑步/跪爬/拳击，线速度上限硬钳 `0.80 m/s`）。
  - `backend="sim"` 且 `profile="full"` 时开放 `LocomotionModeId 0..26` 全动作集；进入跪/爬模式（`5/6/8/14`）时允许放宽倾斜跳闸。
- `upper_body_pose`（v1.5，可选，默认 `"relaxed"`）：`"relaxed"`（站/走/转防甩臂，深蹲随 `height` 平滑过渡；`motion`/`arm_teleop`/拳击/跪爬激活时让出，结束后约 `0.60 s` 余弦收回）| `"default"`。
- `runtime`（v2.0 / v2.1，可选，由 A 端根据租约绑定的 `PolicyArtifact` / `SceneArtifact` 服务端自动注入；省略时为纯 SONIC 遥操）：
  - `robot_model`：平台锁定机型（如 `"g1_dex3"`）。
  - `image_id`：若策略源自 Dev Container 冻结且存在 `frozen_image_id`，A 端**自动优先填入 `frozen_image_id`**，否则填入预置基础镜像 ID。
  - `policy_mode`：
    - `"vla_with_sonic"`（模式 A：上层 VLA 输出 `motion_token[64] + left_hand[7] + right_hand[7]` + 平台 SONIC WBC 保平衡）
    - `"custom_wbc"`（模式 B：用户自定义全身低层 WBC，29 轴关节目标）
    - `"vla_with_custom_wbc"`（模式 C：用户 VLA + 用户自定义 WBC 联合运行）
  - `code_bundle` / `scene_bundle`：可为 `null`；**`url` 同时兼容 `.zip` 与 `.tar.gz` / `.tgz`**（B 端按扩展名/魔数解包并强制校验 `sha256`）。`scene_bundle` 仅作用于 `sim`，B 端加载时强制 `<include>` 平台锁定机器人本体 MJCF。
  - 携带 `runtime` 建连时，B 端同步在 `--network=none` 沙盒中预热用户策略容器（待命态，初始控制权仍归 `teleop`）。

### 2.2 `heartbeat`（5 Hz，建连即发）

```json
{ "type": "heartbeat", "session_id": "real_a1b2c3d4", "seq": 1, "a_ts": 1796712990.123 }
```

### 2.3 `harness`（仅 `sim`，v1.3）

```json
{ "type": "harness", "session_id": "sim_a1b2c3d4", "enabled": false }
```

- `enabled: false` = 放绳（允许自由行走）；`enabled: true` = 挂绳（吊住原地）。
- **B 不再自动放绳**；`connect(reset_sim)` / `reset` / `stop` / `estop` / 心跳超时 / 断链时 B 自动挂绳并发 `event(harness_state)`。
- `backend="real"` 收到时回 `event(harness_sim_only)`。

### 2.4 `teleop`（10 Hz，SONIC planner，v1.5 扩展）

```json
{
  "type": "teleop",
  "session_id": "sim_a1b2c3d4",
  "mode": 4,
  "movement": [0.0, 0.0, 0.0],
  "facing": [1.0, 0.0, 0.0],
  "speed": 0.0,
  "height": 0.55
}
```

- `mode`（int，`0..26`，对齐 SONIC `LocomotionModeId`）：
  - **`safe` 档白名单**（`real` 强制，`sim` 默认）：`0` = `IDLE`（站立）、`1` = `SLOW_WALK`（慢走 `0.20~0.65 m/s`，微步 `≤ 0.30 m/s`）、`2` = `WALK`（行走 `0.45~0.80 m/s`）、`4` = `IDLE_SQUAT`（原地深蹲）。
  - **`full` 档扩展**（仅 `sim` + `profile="full"`）：`3` = `RUN`（最高 `2.50 m/s`）、`5/6/7/8/14`（跪/卧/爬）、`9..13/15/16`（拳击）、`17`（前跳）、`18..26`（风格化行走）。
  - 越权 `mode` 必须拒绝并回 `event(teleop_mode_rejected)`。
- `movement`：移动方向单位向量 `[x前, y左, z上]`；站立时 `[0, 0, 0]`。
- `facing`：朝向单位向量 `[cos(yaw), sin(yaw), 0]`，默认 `[1, 0, 0]`。
- `speed`：速度标量（m/s）；`safe` 档硬限 `≤ 0.80 m/s`（纯侧移建议 `≤ 0.45 m/s`），A 端夹取，B 端二次兜底钳位。
- `height`（float，默认 `-1` 不干预）：当 `mode ∈ {4, 5, 6}` 时生效；`safe` 档钳位 `[0.30, 0.80]` m，`full` 档钳位 `[0.20, 0.80]` m。
- 断流 `> 1.0 s` 时 B 自动回零站立（不锁存）。

### 2.5 `arm_teleop`（10 Hz，仅 `sim`，v1.4）

```json
{
  "type": "arm_teleop",
  "session_id": "sim_a1b2c3d4",
  "side": "right",
  "elbow_ud": 1.0,
  "elbow_lr": 0.0,
  "speed_scale": 1.0,
  "reset": false
}
```

- 仅 `sim` 原地站稳（`> 0.5 s`）响应，`real` 回 `event(arm_teleop_sim_only)`；与 `motion` 互斥；行走请求先平滑回零臂姿再释放。
- `elbow_ud` / `elbow_lr` ∈ `[-1.0, 1.0]`；`reset: true` 按自适应时长 `max(0.5, 1.5 * dist / 0.8)` 平滑回默认臂姿；断流 `> 0.5 s` 速率归零并保持当前目标角。

### 2.6 `motion`（上肢数采轨迹回放，v1.5）

```json
{
  "type": "motion",
  "session_id": "real_a1b2c3d4",
  "action": "play",
  "clip_id": "kit_wave_gentle",
  "speed_scale": 1.0,
  "blend_sec": 0.5
}
```

- 内置平滑挥手资产：`kit_wave_gentle`（默认推荐，4.98 s / 249 帧，`sim` 与 `real` 均已验证）、`kit_wave_high`（3.88 s / 194 帧）；向后兼容别名 `"wave"` → `"kit_wave_gentle"`。
- 前置条件：`policy_live && !latched && mode == 0 (IDLE) && 停稳 && !motion_active`，否则回 `event(motion_rejected)`。首尾必须按 `blend_sec` 平滑插值，回放期间下肢保持站立互锁。

### 2.7 `switch_control`（会话内 VLA ↔ Teleop 热切换，v2.0）

```json
{
  "type": "switch_control",
  "session_id": "real_a1b2c3d4",
  "target": "vla",
  "prompt": "pick up the red cup on the table"
}
```

- `target`：`"teleop"` | `"vla"`。
- 切入 `"vla"` 前置条件：机器人处于站稳态（底盘线/角速度 ≈ 0）、未急停锁存且 VLA 沙盒容器已预热就绪；切入前 B 端调用 `policy.reset()`。
- 响应：成功回 `event(control_switched){active, prompt}`；拒绝回 `event(control_switch_rejected){reason, detail}`（`reason`: `"not_standing"` | `"vla_not_loaded"` | `"estop_latched"`）。
- **人工接管最高优先级**：VLA 运行期间，收到 `switch_control(target="teleop")`、手柄 `RT` 强行推杆或 `estop`，B 端必须**立即剥夺 VLA 输出权**并切回人工安全控制/阻尼。

### 2.8 `validate`（无头 MuJoCo 冒烟验签，v2.0 / v2.1）

```json
{
  "type": "validate",
  "job_id": "val_20261208_abc123",
  "robot_model": "g1_dex3",
  "image_id": "mvp/g1-dev-base:1.0",
  "policy_mode": "vla_with_sonic",
  "code_bundle": {
    "url": "http://10.151.43.59:8000/files/policies/<sha256>.tar.gz",
    "sha256": "<64-hex>",
    "entrypoint": "main:ExampleMyVLAPolicy"
  },
  "scene_bundle": null,
  "steps": 50
}
```

- B 端执行流程：
  1. 推送 `event(asset_downloading)`，下载并校验 `sha256`（支持 `.zip` / `.tar.gz` / `.tgz`）；
  2. 推送 `event(validating)`，在 `--network=none` 容器内实例化 `entrypoint`，调用 `on_init()`、`reset()`，在无头 MuJoCo 中跑满 `steps` 步；
  3. 全程推送 `log` 报文（带 `job_id`）；
  4. 检查依赖导入、动作维度（`64 + 7 + 7` 或 WBC 29 轴）、无 `NaN/Inf`、平均单步耗时 ≤ 200 ms、物理无发散/穿模；
  5. 推送终态 `event(validation_report)`（`data: { passed, steps_completed, avg_step_ms, p95_step_ms, error_stage, detail }`）。A 端单任务超时 180 s。

### 2.9 云端开发容器生命周期与对账指令（v2.1 方案 B 单网关）

1. **`dev_start`（创建或唤醒开发容器，默认 CPU-only）**：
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
- B 端在 `telehub-dev-net` 中拉起容器（`--cpus=2.0 --memory=8g --pids-limit=256 --security-opt=no-new-privileges:true --label telehub.managed=true`），响应 `event(dev_ready)`（`data: { container_id, route_path: "/dev-env/<id>/", access_token, disk_used_mb, volume_path }`）或 `event(dev_error)`。

2. **`dev_stop`（休眠容器，保留 100 GB `/workspace` 卷）**：
```json
{ "type": "dev_stop", "container_id": "dev_u2_a1b2c3" }
```
- 执行 `docker stop` 释放 CPU/内存与运行名额，保留持久卷（Platform A 30 分钟空闲自动触发）；回 `event(dev_stopped)`。

3. **`dev_destroy`（彻底销毁容器与持久卷）**：
```json
{ "type": "dev_destroy", "container_id": "dev_u2_a1b2c3" }
```
- 幂等执行 `docker rm -f` + 删除 `/data/telehub/workspaces/<id>`（用户确认销毁、7 天僵尸 TTL 到期或孤儿对账强清触发）；回 `event(dev_destroyed)`。

4. **`dev_list`（孤儿对账与磁盘占用同步）**：
```json
{ "type": "dev_list" }
```
- B 端返回 `event(dev_list_resp)`（`data: { containers: [{ container_id, status, disk_used_mb }] }`），Platform A 启动时与每 5 分钟自动清理孤儿容器并修正状态与 `disk_used_mb`。

5. **`dev_freeze`（冻结 `/workspace` 为不可变快照）**：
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
- B 端将 `/workspace` 打包为只读 `.tar.gz` 并计算 `sha256`；若容器内安装了额外 Python/系统依赖，则 `docker commit` 为只读镜像 `frozen_image_id`（否则可返回 `null` 复用原基础镜像）。
- B 端响应 `event(dev_frozen)`（`data: { container_id, sha256, frozen_image_id, bundle_url }`）。Platform A 收到后自动入库不可变 `PolicyArtifact(source_type="dev_freeze")` 并**立即下发 `validate` 冒烟验签**。

### 2.10 `ramp_confirm` / `reset_estop` / `reset` / `stop` / `estop` / `status`

```json
{ "type": "ramp_confirm", "session_id": "real_a1b2c3d4" }
{ "type": "reset_estop",  "session_id": "real_a1b2c3d4" }
{ "type": "reset",        "session_id": "sim_a1b2c3d4" }
{ "type": "stop",         "session_id": "real_a1b2c3d4" }
{ "type": "estop",        "session_id": "real_a1b2c3d4", "reason": "user_click" }
{ "type": "status" }
```

- `ramp_confirm`：仅 `real` 且 `phase == "wait_confirm"` 时有效（现场人工确认站稳后进入 RL）。
- `reset_estop`：仅 `real` 桥急停锁存时有效，成功回 `event(estop_reset_done)`。

---

## 3. B → A 消息详解

### 3.1 `heartbeat_ack`

```json
{
  "type": "heartbeat_ack",
  "session_id": "real_a1b2c3d4",
  "seq": 1,
  "a_ts": 1796712990.123,
  "b_ts": 1796712990.130
}
```

### 3.2 `state`（20 Hz）

```json
{
  "type": "state",
  "session_id": "real_a1b2c3d4",
  "ts": 1796712990.2,
  "mode_machine": 4,
  "arms": {
    "g1_full_body":  { "q": [/* 29 floats, rad */], "dq": [/* 29 floats, rad/s */] },
    "g1_upper_body": { "q": [/* 17 floats, rad */], "dq": [/* 17 floats, rad/s */] }
  },
  "base": { "pos": [0.0, 0.0, 0.78], "vel": [0.0, 0.0, 0.0] },
  "imu":  { "quat": [1.0, 0.0, 0.0, 0.0], "omega": [0.0, 0.0, 0.0], "ts": 1796712990.2 },
  "tele": { "track_err": 0.099, "track_j": 10, "rej": 0, "age_ms": 2 },
  "phase": "rl"
}
```

- `q`/`dq` 为 Unitree G1 SDK 电机序（见 §6）；`imu.quat` 统一为 **`[w, x, y, z]`**；`backend="sim"` 时 `base.pos` 与 `imu.quat` 填 MuJoCo 真值。
- `tele`（v1.4+）：门禁关键指标（`track_err` 限 `≤ 0.25 rad`、`rej` 应为 `0`、`age_ms` 为目标包延迟）。
- `phase`（v1.4+）：`starting` | `ramp_start` | `wait_confirm` | `confirm_sent` | `ready_gate` | `rl` | `stopped`（或 `null`）。

### 3.3 `status`（v1.5 能力声明）

```json
{
  "type": "status",
  "session": {
    "session_id": "sim_a1b2c3d4",
    "mode": "teleop",
    "backend": "sim",
    "live": true,
    "motion_active": false,
    "phase": "rl"
  },
  "latched": false,
  "bridge_host": "127.0.0.1",
  "harness_enabled": true,
  "arm_teleop_supported": true,
  "profile": "safe",
  "supported_modes": [0, 1, 2, 4],
  "available_clips": ["kit_wave_gentle", "kit_wave_high"]
}
```

### 3.4 `log`（实时容器日志流，v2.0）

```json
{
  "type": "log",
  "session_id": "sim_001",
  "job_id": "val_20261208_abc123",
  "stream": "stdout",
  "ts": 1796712990.12,
  "line": "[VLA] Loaded safetensors weights in 3.2s, inference avg 42ms"
}
```

- `stream`：`"stdout"` | `"stderr"`；验签任务必带 `job_id`，会话内运行日志必带 `session_id`。

### 3.5 `event` 全表

统一结构：`{"type":"event","session_id":"...","job_id":"...","event":"<name>","ts":...,"data":{...}}`

| `event` | `data` 字段 | 含义 | 版本 |
| :--- | :--- | :--- | :--- |
| `connected` | `mode`, `backend` | `observe` 连接成功 | v1.2 |
| `session_started` | `mode`, `backend` | 子进程已启动（TRT / 策略预热中） | v1.2 |
| `policy_live` | `mode`, `backend` | 策略就绪，`harness`/`teleop`/`arm_teleop`/`motion`/`switch_control` 自此生效 | v1.2 |
| `sim_reset_done` | `{}` | `sim` 复位完成 | v1.2 |
| `sim_stack_stopped` | `pids` | `real` 建连时自动停本机 sim 栈 | v1.4 |
| `harness_state` | `enabled`, `pelvis_z` | 挂绳/放绳状态变化（含 B 自动挂绳） | v1.3 |
| `harness_sim_only` / `harness_failed` | `detail?` | 非 `sim` 或放绳失败 | v1.3 |
| `motion_started` / `motion_done` / `motion_rejected` | `clip_id`, `duration_sec?`, `status?`, `reason?` | 上肢轨迹回放生命周期 | v1.2 |
| `arm_teleop_started` / `arm_teleop_rejected` / `arm_teleop_sim_only` | `reason?`, `detail?` | 右臂增量遥操接管/拒绝/仅 sim | v1.4 |
| `teleop_mode_rejected` | `mode`, `profile`, `reason` | 收到当前档位不允许的 `teleop.mode` | v1.5 |
| `ramp_start` / `wait_confirm` / `ready_gate` | `{}` | `real` 起身 ramp → 等待人工确认 → 门禁通过进入 RL | v1.4 |
| `ramp_confirmed` / `ramp_confirm_rejected` | `reason?`, `phase?` | `ramp_confirm` 接受/拒绝 | v1.4 |
| `need_estop_reset` / `estop_reset_done` / `real_not_enabled` | `{}` | 真机桥急停需复位 / 复位完成 / 真机未启用 | v1.4 |
| `asset_downloading` / `validating` | `job_id?`, `detail?` | 冒烟验签下载资产 / 无头容器运行中 | **v2.0** |
| `validation_report` | `passed`, `steps_completed`, `avg_step_ms`, `p95_step_ms`, `error_stage`, `detail` | 冒烟验签终态报告（带顶层 `job_id`） | **v2.0** |
| `control_switched` / `control_switch_rejected` | `active`, `prompt?` / `reason`, `detail?` | 会话内 `teleop` ↔ `vla` 热切换结果 | **v2.0** |
| `vla_timeout` / `vla_exit` | `detail?`, `rc?` | VLA 超时（> 500 ms）或异常退出，自动切回 `teleop` 站稳 | **v2.0** |
| `dev_ready` / `dev_stopped` / `dev_destroyed` / `dev_list_resp` / `dev_frozen` / `dev_error` | `container_id`, `route_path?`, `access_token?`, `disk_used_mb?`, `containers?`, `destroyed?`, `sha256?`, `frozen_image_id?`, `bundle_url?`, `detail?` | 云端开发容器启动、休眠、销毁、孤儿对账、不可变冻结与错误通知 | **v2.1** |
| `safety_trip` | `detail` | 倾斜/关节超限/速度超限/`estop` 跳闸（锁存） | v1.2 |
| `session_stopped` | `reason` (`a_request` \| `a_estop` \| `a_heartbeat_timeout` \| `a_link_lost`) | 会话停止通知 | v1.2 |
| `client_exit` | `rc` | 客户端子进程退出 | v1.2 |
| `busy` / `video_busy` | `holder_session_id`, `holder_remote`, `latched` / `cam` | 单实例/单相机互斥占用 | v1.2 / v1.3 |
| `session_exists` / `bad_mode` / `bad_backend` / `need_host` / `bad_message` | `detail?` | 参数校验失败 | v1.2 |

---

## 4. 手柄与键盘映射（浏览器 / A 端实现，B 不感知）

| 输入（Xbox 手柄 / 键盘） | 映射行为 |
| :--- | :--- |
| 左摇杆 / `W A S D` | `movement` 单位向量 + 幅度映射到 `speed`（`safe` 档 `≤ 0.80 m/s`），死区 `0.15` |
| 右摇杆水平 / `Q E` | 积分更新朝向单位向量 `facing` |
| **RT 右扳机 (`> 0.5`) / `Shift`** | 死人开关（按住发非零 `movement`；松开立即发 `mode: 0` 回零站立；VLA 期间按下立即强行接管） |
| **十字键 ↑↓←→ / 方向键 ↑↓←→** | `arm_teleop`（仅 `sim` / 本地 WASM）：右手肘上下 / 左右控制 |
| **B 键 / `Space`** | 触发 `motion{action:"play", clip_id:"kit_wave_gentle", blend_sec:0.5}`（仅停稳站立时有效） |
| **Start 键 / 网页结束按钮** | 发送 `stop`（平滑站稳退出、自动挂绳、不锁存） |
| **LB + RB 组合 / `Esc` / 红色急停按钮** | 发送 `estop`（立即切阻尼并锁存） |

---

## 5. 安全、隔离与真机准入红线（绝不放宽）

1. **TRT 构建期心跳不阻塞**：主进程在 200 ms 内正常回复 `heartbeat_ack`，模型构建与推理在独立子进程/容器执行。
2. **分阶段心跳超时**：`phase="rl"` 为 **3.0 s**；使能前（`starting`/`ramp_start`/`wait_confirm`/`confirm_sent`/`ready_gate`）为 **30.0 s**。超时立刻切阻尼、挂绳、锁存并发 `session_stopped(a_heartbeat_timeout)`。
3. **三级断流与快慢双频兜底**：
   - `teleop` 断流 `> 1.0 s` 自动回零站立（不锁存）；
   - `arm_teleop` 断流 `> 0.5 s` 速率归零保持当前目标角（不锁存）；
   - `vla_with_sonic` 模式下底层 SONIC 以 ≥50 Hz 常驻保平衡；VLA 超过 **500 ms** 无输出或崩溃，SONIC 保持最后安全姿态站稳并上报 `vla_timeout` / `vla_exit`，绝不断力矩摔机。
4. **倾斜保护与真机硬限制**：`gravity_z > -0.5` 立刻急停锁存（仅 `sim` + `full` 跪/爬模式允许放宽）。`backend="real"` 强制锁定 `profile="safe"`、`mode ∈ {0, 1, 2, 4}`、`speed ≤ 0.80 m/s`、`height ∈ [0.30, 0.80]`、`pd-target-margin=0`、`track_err ≤ 0.25 rad`、关节速度保护 `15 rad/s`。
5. **网络与容器强隔离（v2.0 / v2.1）**：
   - 冒烟验签与评测/真机策略容器**强制 `--network=none`**，仅通过宿主机挂载的本地 Unix Socket / 共享内存与 B 端 Safety Proxy 通信，严禁直连外网或 Orin `192.168.123.x` 网段；
   - **开发态与评测/真机态严格分离**：Dev Container 严禁直连真机 Orin 网段与宿主机 ZMQ 总线，只允许通过 `dev_freeze` 产出不可变只读快照后流转至验签与评测。
6. **两级真机准入门禁与运维复位（Platform A，v2.1）**：
   - 挂载用户自定义策略上真机时，必须**依次通过两道门禁**：Stage 1 无头冒烟验签（`verified=true`）**且** Stage 2 云仿真交互验收（`sim_verified=true`），并校验 5 字段护照指纹 `(sha256, robot_model, image_id, policy_mode, entrypoint)` 一致性（策略变更须重新验签）；
   - 当 A 端启用 `REAL_REQUIRE_OPS_RESET=true` 时，每次真机租约释放自动将工位置为 `PENDING_RESET`，拦截后续真机预约直至现场管理员确认复位为 `READY`。
7. **无线部署前提（真机）**：Orin 端与 B 端无线网卡必须关闭 Wi-Fi Power Save（`power_save off`），防止 100~300 ms 延迟尖峰触发 Bridge 看门狗。

---

## 6. 附录：29 / 17 关节序与四元数约定

29 轴（`g1_full_body.q` / `dq`，Unitree G1 SDK 电机序，单位 `rad` / `rad/s`）：

```text
left_hip_pitch left_hip_roll left_hip_yaw left_knee left_ankle left_ankle_roll
right_hip_pitch right_hip_roll right_hip_yaw right_knee right_ankle right_ankle_roll
waist_yaw waist_roll waist_pitch
left_shoulder_pitch left_shoulder_roll left_shoulder_yaw left_elbow
left_wrist_roll left_wrist_pitch left_wrist_yaw
right_shoulder_pitch right_shoulder_roll right_shoulder_yaw right_elbow
right_wrist_roll right_wrist_pitch right_wrist_yaw
```

- 17 轴（`g1_upper_body.q`）= 上表第 13..29 项（索引 `12..28`）。
- `imu.quat` 统一为 `[w, x, y, z]`。
