# A↔B 接口总契约协议（当前版本：v1.4）

> **文档维护规则**：本文件为平台服务器 A ↔ 边缘算力节点 B（`edge-executor`）的**当前全量总契约（Single Source of Truth）**。  
> 后续所有新增或修改统一在本文档更新；每次对外发给其他同事联调的迭代变更，仍按版本号单独输出增量文档（如 `A_B_PROTOCOL_v1.3.md`、`A_B_PROTOCOL_v1.4.md`）。

### 版本演进记录

| 版本 | 增量文档 | 主要内容 |
| :--- | :--- | :--- |
| **v1.2** | [A_B_PROTOCOL_v1.2.md](./A_B_PROTOCOL_v1.2.md) | `session_id` 全局隔离、5 Hz `heartbeat`/`heartbeat_ack` 测 RTT、10 Hz SONIC `teleop`、`motion` 上肢挥手回放与 0.5 s 插值互锁、`reset` 仿真复位、`stop` 与 `estop` 分级、20 Hz 29/17 关节 `state`、独立 Binary `/video` 通道 |
| **v1.3** | [A_B_PROTOCOL_v1.3.md](./A_B_PROTOCOL_v1.3.md) | `/video` 双相机（`cam=camera_4` 第一人称 + `cam=camera_third` 第三视角）、显式放绳/挂绳 `harness` 与 `event(harness_state)`、`status.harness_enabled` |
| **v1.4** | [A_B_PROTOCOL_v1.4.md](./A_B_PROTOCOL_v1.4.md) | 上肢右肘增量遥操 `arm_teleop`（手柄十字键 / 键盘方向键）、0.5 s 断流保持、与 `motion` 互锁、`status.arm_teleop_supported` |

---

## 0. 架构与传输总口径

```text
[用户浏览器] ──(局域网 HTTP/WS)──▶ [平台服务器 A (FastAPI :8000 + MediaMTX :8889)]
                                          │
                                          ├── /ws/control ──(有线局域网透传)──▶ [边缘节点 B (:8765/control)]
                                          ├── /ws/video   ──(有线局域网透传)──▶ [边缘节点 B (:8765/video)]
                                          └── 全景摄像头 S ──(直连 A)─────────▶ [MediaMTX WHEP]
                                                                                     │
                                          [边缘节点 B (4090 PC)] ──(ZMQ WiFi ≤20ms)──▶ [真机 G1 Orin C]
```

- **协议透传红线**：`浏览器 ↔ A ↔ B` 直接复用本协议的扁平 JSON 格式，A 不做冗余字段转换，仅负责单机租约互斥（`POST /api/lease`）、在 `backend="real"` 缺省 `host` 时注入 Orin IP、以及浏览器断连时补发 `stop` 并释放租约。
- **主控通道**：`ws://<B_IP>:8765/control` — UTF-8 JSON 文本帧，单帧上限 **256 KB**。所有会话内消息均带 `session_id`，与当前活跃会话不匹配的消息直接丢弃。
- **视频通道**：`ws://<B_IP>:8765/video?session_id=<SID>&cam=<CAM>` — 纯 **Binary 帧**，10 Hz。
  - 二进制帧格式：`[0..7]` IEEE 754 `float64` **大端序（Big-Endian, `>d`）** B 端 Unix 秒级时间戳 `ts`，`[8..N]` 裸 JPEG 字节流。
  - `cam` 取值：`camera_4`（第一人称，默认）、`camera_third`（第三视角，仅 `sim`）。每路各自建立独立 WS 连接；同一 `cam` 同时仅允许 1 个连接，不同 `cam` 互不影响。
  - 降级兼容：若 B 暂未拆 `/video`，可在 `/control` 发 `{"type":"video","session_id":"...","ts":...,"jpeg_b64":"..."}`（限制 `≤ 640×360`、画质 `60–70%`、队列深度 `1` 丢旧帧，严禁阻塞心跳）。
- **单实例互斥**：同一时刻 B 仅服务 1 个 `/control` 连接，第二个连接收到 `event(busy)` 后被断开。
- **时钟与 RTT**：B 端 `ts` 为 Unix 秒（float）；测延迟统一用 `heartbeat` ↔ `heartbeat_ack` 的 `a_ts` 计算 RTT（`now - a_ts`），不直接相减两端本地时钟。

---

## 1. 消息交互总表

| 方向 | 通道 | `type` | 频率 | 用途 |
| :--- | :--- | :--- | :--- | :--- |
| A → B | `/control` | `connect` | 事件 | 建立会话（`mode` / `backend` / `host` / `reset_sim` / `record`） |
| A → B | `/control` | `heartbeat` | **≥ 5 Hz** | 存活证明 + RTT 测算（**建连即发，断 1.0 s 锁存急停**） |
| A → B | `/control` | `harness` | 事件 | 仅 `sim`：显式放绳（`enabled:false`）/ 挂绳（`enabled:true`） |
| A → B | `/control` | `teleop` | **10 Hz** | SONIC 下肢行走指令（仅 `policy_live` 且放绳站稳后生效） |
| A → B | `/control` | `arm_teleop` | **10 Hz** | 上肢右肘增量遥操（非零或松手补零帧发送） |
| A → B | `/control` | `motion` | 事件 | 上肢数采轨迹回放（`play` / `cancel`，如 `"wave"`） |
| A → B | `/control` | `reset` | 事件 | 仅 `sim`：调用 MuJoCo `mj_resetData` 复位位姿（自动挂绳） |
| A → B | `/control` | `stop` | 事件 | **正常结束**：平滑减速回零站稳、取消 `motion`、自动挂绳（**不锁存**） |
| A → B | `/control` | `estop` | 事件 | **物理急停**：立刻中止并切阻尼（`kp=0, kd=8`）、自动挂绳、置 `latched=true` |
| A → B | `/control` | `status` | 按需 | 查询会话、锁存、绳状态、可用片段与能力声明 |
| B → A | `/control` | `heartbeat_ack` | 应答 | 原样回带 `seq`、`a_ts` 并附 `b_ts` |
| B → A | `/control` | `state` | **20 Hz** | 29/17 关节 `q/dq` + `base.pos/vel` + `imu.quat[w,x,y,z]/omega` |
| B → A | `/control` | `event` | 事件 | 生命周期 / `policy_live` / `harness_state` / `motion_*` / 安全 / 错误 |
| B → A | `/control` | `status` | 应答 | 回复 `status` 查询 |
| B → A | `/video` | *(Binary)* | **10 Hz** | `[8B float64 BE ts] + [raw JPEG]`（`cam=camera_4` / `camera_third`） |

---

## 2. A → B 消息详解

### 2.1 `connect`
```json
{
  "type": "connect",
  "session_id": "sess_a1b2c3d4",
  "mode": "teleop",
  "backend": "sim",
  "host": "192.168.1.100",
  "reset_sim": true,
  "record": false
}
```
- `mode`：`"observe"`（只看）| `"auto"`（自主站立演示）| `"teleop"`（遥操）。
- `backend`：`"sim"`（B 本机仿真）| `"real"`（Orin 真机，`host` 必填，A 自动注入）。
- `reset_sim`：默认 `true`，仅 `sim` 生效，建连前自动复位并挂绳。断链或 `latched=true` 后须用新 `session_id` 重新 `connect` 解锁。

### 2.2 `heartbeat`（≥ 5 Hz，建连即发）
```json
{ "type": "heartbeat", "session_id": "sess_a1b2c3d4", "seq": 1, "a_ts": 1795762990.123 }
```

### 2.3 `harness`（仅 `sim`，v1.3）
```json
{ "type": "harness", "session_id": "sess_a1b2c3d4", "enabled": false }
```
- `enabled: false` = 放绳（允许自由行走）；`enabled: true` = 挂绳（吊住原地）。
- **B 不再自动放绳**；`connect(reset_sim)` / `reset` / `stop` / `estop` / 心跳超时 / 断链时 B 自动挂绳并发 `event(harness_state)`。
- `backend="real"` 收到时回 `event(harness_sim_only)`。

### 2.4 `teleop`（10 Hz，SONIC planner）
```json
{
  "type": "teleop",
  "session_id": "sess_a1b2c3d4",
  "mode": 1,
  "movement": [1.0, 0.0, 0.0],
  "facing": [1.0, 0.0, 0.0],
  "speed": 0.5,
  "height": -1
}
```
- `mode`：`0` = 站立，`1` = 慢走（`0.1–0.8 m/s`，MVP 统一限幅 `≤ 0.8 m/s`），`2` = 走（`0.8–2.5 m/s`）。**限幅在 A/浏览器端完成**，B 透传不夹取。
- `movement`：移动方向单位向量 `[x前, y左, z上]`；站立时 `[0, 0, 0]`。
- `facing`：朝向单位向量 `[cos(yaw), sin(yaw), 0]`，默认 `[1, 0, 0]`。
- `speed`：速度标量（m/s）；`height`：可选，`-1` 表示默认。
- 断流 > 1.0 s 时 B 自动回零站立（不锁存）。

### 2.5 `arm_teleop`（10 Hz，上肢右肘增量遥操，v1.4）
```json
{
  "type": "arm_teleop",
  "session_id": "sess_a1b2c3d4",
  "side": "right",
  "elbow_ud": 1.0,
  "elbow_lr": 0.0,
  "speed_scale": 1.0,
  "reset": false
}
```
- `elbow_ud` ∈ `[-1.0, 1.0]`：`+1` 上抬 / `-1` 下放 / `0` 保持（建议联动 `right_elbow_joint` + `0.55× right_shoulder_pitch_joint`）。
- `elbow_lr` ∈ `[-1.0, 1.0]`：`+1` 左摆 / `-1` 右摆 / `0` 保持（建议联动 `right_shoulder_yaw_joint` + `0.4× right_shoulder_roll_joint`）。
- `reset: true` 时平滑插值（0.5 s）回默认臂姿；断流 > 0.5 s 时速率归零并保持当前目标角；`motion` 回放期间忽略 `arm_teleop`。

### 2.6 `motion`（上肢数采轨迹回放）
```json
{
  "type": "motion",
  "session_id": "sess_a1b2c3d4",
  "action": "play",
  "clip_id": "wave",
  "speed_scale": 1.0,
  "blend_sec": 0.5
}
```
- 前置条件：`policy_live=true`、机器人停稳站立（`mode=0` 且速度 ≈ 0）、无其他回放任务；否则回 `event(motion_rejected)`。
- 强约束：首尾必须按 `blend_sec`（默认 `0.5 s`）平滑插值，严禁阶跃赋值；回放期间下肢保持站立互锁；`estop` 或倾斜保护立即中止。

### 2.7 `reset` / `stop` / `estop` / `status`
```json
{ "type": "reset",  "session_id": "sess_a1b2c3d4" }
{ "type": "stop",   "session_id": "sess_a1b2c3d4" }
{ "type": "estop",  "session_id": "sess_a1b2c3d4", "reason": "user_click" }
{ "type": "status" }
```

---

## 3. B → A 消息详解

### 3.1 `heartbeat_ack`
```json
{
  "type": "heartbeat_ack",
  "session_id": "sess_a1b2c3d4",
  "seq": 1,
  "a_ts": 1795762990.123,
  "b_ts": 1795762990.135
}
```

### 3.2 `state`（20 Hz）
```json
{
  "type": "state",
  "session_id": "sess_a1b2c3d4",
  "ts": 1795762990.9,
  "mode_machine": 4,
  "arms": {
    "g1_full_body":  { "q": [/* 29 floats, rad */], "dq": [/* 29 floats, rad/s */] },
    "g1_upper_body": { "q": [/* 17 floats, rad */], "dq": [/* 17 floats, rad/s */] }
  },
  "base": { "pos": [0.0, 0.0, 0.78], "vel": [0.0, 0.0, 0.0] },
  "imu":  { "quat": [1.0, 0.0, 0.0, 0.0], "omega": [0.0, 0.0, 0.0], "ts": 1795762990.9 }
}
```
- `q`/`dq` 为 Unitree G1 SDK 电机序；`imu.quat` 统一为 **`[w, x, y, z]`**；`backend="sim"` 时 `base.pos` 与 `imu.quat` 填充 MuJoCo 真值。

### 3.3 `status`
```json
{
  "type": "status",
  "session": {
    "session_id": "sess_a1b2c3d4",
    "mode": "teleop",
    "backend": "sim",
    "live": true,
    "motion_active": false
  },
  "latched": false,
  "bridge_host": "127.0.0.1",
  "harness_enabled": true,
  "arm_teleop_supported": true,
  "available_clips": ["wave"]
}
```

### 3.4 `event`
统一结构：`{"type":"event","session_id":"...","event":"<name>","ts":...,"data":{...}}`

| `event` | `data` 字段 | 含义 |
| :--- | :--- | :--- |
| `connected` | `mode`, `backend` | `observe` 连接成功 |
| `session_started` | `mode`, `backend` | 子进程已启动（TRT 预热中，尚未就绪） |
| `policy_live` | `mode` | 策略就绪，`harness` / `teleop` / `arm_teleop` / `motion` 自此生效 |
| `harness_state` | `enabled`, `pelvis_z` | 每次挂绳/放绳状态变化时推送（含 B 自动挂绳） |
| `harness_sim_only` / `harness_failed` | `detail?` | 非 `sim` 或放绳失败 |
| `sim_reset_done` | `{}` | 仿真复位完成 |
| `motion_started` / `motion_done` / `motion_rejected` | `clip_id`, `duration_sec?`, `status?`, `reason?` | 上肢数采轨迹回放生命周期 |
| `arm_teleop_sim_only` / `arm_teleop_rejected` | `detail?` | 上肢手动遥操拒绝通知（可选） |
| `safety_trip` | `detail` | 安全跳闸（倾斜/关节超限/`estop`），随后发 `client_exit` |
| `session_stopped` | `reason` (`a_request` \| `a_estop` \| `a_heartbeat_timeout` \| `a_link_lost`) | 会话停止通知 |
| `client_exit` | `rc` | 客户端进程退出 |
| `busy` / `session_exists` / `bad_mode` / `bad_backend` / `need_host` / `bad_message` | `detail?` | 互斥或参数校验失败 |

---

## 4. 手柄与键盘映射（浏览器 / A 端实现，B 不感知）

| 输入（Xbox 手柄 / 键盘） | 映射行为 |
| :--- | :--- |
| 左摇杆 / `W A S D` | `movement` 单位向量 + 幅度映射到 `speed`（`mode: 1`, `0.1–0.8 m/s`），死区 `0.15` |
| 右摇杆水平 / `Q E` | 积分更新朝向单位向量 `facing` |
| **RT 右扳机 (`> 0.5`) / `Shift`** | 死人开关（按住才发非零 `movement`；松开立即发 `mode: 0` 回零站立） |
| **十字键 ↑↓←→ / 方向键 ↑↓←→** | `arm_teleop`（WASM 练手 + 云仿真）：右手肘上下 / 左右控制 |
| **B 键 / `Space`** | 触发 `motion{action:"play", clip_id:"wave", blend_sec:0.5}`（仅停稳站立时有效） |
| **Start 键 / 网页结束按钮** | 发送 `stop`（平滑站稳退出、自动挂绳、不锁存） |
| **LB + RB 组合 / `Esc` / 红色急停按钮** | 发送 `estop`（立即切阻尼并锁存） |

---

## 5. 安全契约与标准操作时序

1. **TRT 构建期心跳不阻塞**：建连后 A/浏览器立即以 ≥ 5 Hz 发送 `heartbeat`，B 须在子进程构建引擎，主线程 200 ms 内正常回复 `heartbeat_ack`。
2. **放绳站稳红线**：`connect → session_started → policy_live → harness{enabled:false} → 原地站稳 ~1.5 s（前端硬互锁连发 mode:0）→ teleop@10Hz`。
3. **两级超时兜底**：心跳断 `> 1.0 s` 立即切阻尼并锁存；`teleop` 断流 `> 1.0 s` 自动回零站立；`arm_teleop` 断流 `> 0.5 s` 速率归零保持当前目标角。
4. **倾斜保护与 lease 清理**：倾斜越限（`gravity_z > -0.5`）立刻急停；B 退出时自动清理 TongRobot 桥 lease；A 在浏览器断连时自动发 `stop` 并释放单机租约。
