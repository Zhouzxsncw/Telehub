# A↔B 接口协议 v1.5 · 合并完整版（单一权威契约）

> **版本**：`v1.5-merged` · 2026-12-02 · 在 B 端 `A_B_PROTOCOL_v1.4_full.md` 基础上**向后兼容**扩展，完整接入 `tongrobot_g1_sonic_handover_20261202` 最小 MVP 全部能力（SONIC `LocomotionModeId 0..26`、`safe`/`full` 档位、深蹲无级调高 `height`、`upper_body_pose` 防甩臂、`kit_wave_gentle` / `kit_wave_high` 真机平滑挥手）。
> **适用范围**：平台 A（透传代理 + React 前端）↔ 边缘 B（4090 PC `edge-executor`，WS `0.0.0.0:8765`）。
> **架构原则**：**B 是服务器，只负责执行、安全兜底与全量回传；A 负责前端展示、手柄/键盘输入映射与 `safe`/`full` 状态机，并将 JSON 原样透传给 B（不做字段重命名）。**

---

## 0. 传输通道与总契约

### 0.1 双 WebSocket 通道
1. **主控通道** `ws://<B_IP>:8765/control`：UTF-8 JSON 文本帧，单帧 ≤ **256 KB**；会话内所有消息均带 `session_id`，不匹配直接丢弃。
2. **视频通道** `ws://<B_IP>:8765/video?session_id=<SID>&cam=<CAM>`：Binary 帧 **10 Hz**：
   - `[0..7]` float64 **大端** Unix 秒 `ts`；`[8..N]` 裸 JPEG。
   - `cam=camera_4` 第一人称（`sim` 虚拟相机 / `real` 头部相机）；`cam=camera_third` 第三视角（**仅 `sim` 有源**）。
   - 省略 `cam` 默认 `camera_4`。同一 `cam` 同时仅允许一个连接，第二个被断开（`video_busy`）；不同 `cam` 互不影响。
3. **单实例互斥**：同一时刻 B 仅服务一个 `/control` 会话；第二个连接收 `event(busy){holder_session_id, holder_remote, latched}` 后被断开。

### 0.2 时钟与延迟
- 所有 `ts` 为 Unix 秒 float；不强依赖时钟同步；RTT 由 `heartbeat.a_ts` 与 `heartbeat_ack` 计算（`now - a_ts`）。
- **浏览器心跳铁律**：A 端必须在 **Web Worker** 中以 **5 Hz（200 ms）** 驱动心跳，防止浏览器切后台节流页面 `setInterval` 导致误触发心跳超时。

---

## 1. 消息交互总表

| 方向 | 通道 | type | 频率 | 用途 | 版本 |
| :-- | :-- | :-- | :-- | :-- | :-- |
| A→B | control | `connect` | 事件 | 建会话（含 `profile` / `upper_body_pose`） | v1.2 / **v1.5 扩展** |
| A→B | control | `heartbeat` | **5 Hz** | 存活 + RTT；建连即发 | v1.2 |
| A→B | control | `teleop` | 10 Hz | 下肢运动（`mode 0..26` + `height`） | v1.2 / **v1.5 扩展** |
| A→B | control | `arm_teleop` | 10 Hz（按需） | 右臂增量遥操（仅 `sim`） | v1.4 |
| A→B | control | `motion` | 事件 | 上肢轨迹回放 `play`/`cancel`（挂载 `kit_wave_gentle` 等） | v1.2 / **v1.5 挂载资产** |
| A→B | control | `harness` | 事件 | 显式放绳/挂绳（仅 `sim`） | v1.3 |
| A→B | control | `ramp_confirm` | 事件 | `real`：人工现场确认进入 RL | v1.4 |
| A→B | control | `reset_estop` | 事件 | `real`：人工复位桥急停锁存 | v1.4 |
| A→B | control | `reset` | 事件 | 仅 `sim`：MuJoCo 复位 | v1.2 |
| A→B | control | `stop` | 事件 | 正常结束（**不锁存**） | v1.2 |
| A→B | control | `estop` | 事件 | 物理急停（**锁存**） | v1.2 |
| A→B | control | `status` | 按需 | 查询会话/锁存/绳/能力/clips | v1.2 / **v1.5 扩展** |
| B→A | control | `heartbeat_ack` | 应答 | 回带 `seq`/`a_ts` + `b_ts` | v1.2 |
| B→A | control | `state` | 20 Hz | 关节 `q`/`dq` + `base` + `imu` + `tele` 门禁 + `phase` | v1.2 / v1.4 |
| B→A | control | `event` | 事件 | 生命周期/安全/回放/绳/`real` 阶段/模式拒绝 | v1.2~**v1.5** |
| B→A | control | `status` | 应答 | 回复状态与能力声明 | v1.2~**v1.5** |
| B→A | video | Binary | 10 Hz | `[8B BE ts] + JPEG` | v1.2 / v1.3 |

---

## 2. A→B 消息详情

### 2.1 `connect`（v1.5 扩展可选字段）
```json
{
  "type": "connect",
  "session_id": "sess_x",
  "mode": "teleop",
  "backend": "sim",
  "host": "192.168.123.164",
  "reset_sim": true,
  "record": false,
  "profile": "safe",
  "upper_body_pose": "relaxed"
}
```
- `mode`：`observe` | `auto` | `teleop`。
- `backend`：`sim` | `real`（`real` 时 `host` 必填 = Orin IP，A 后端代理可自动注入）。
- `reset_sim`：默认 `true`，仅 `sim` 生效。**`real` connect 自动停 B 本机 sim 栈**（回 `sim_stack_stopped`）。
- **`profile`（v1.5 新增，可选，默认 `"safe"`）**：`"safe"` | `"full"`。
  - **`backend="real"` 强安全约束**：无论 A 传入什么，B 端**强制锁定为 `"safe"`**（不允许关闭倾斜保护，不允许跑步/跪爬/拳击，线速度上限硬钳 `0.80 m/s`）。
  - **`backend="sim"` 且 `profile="full"`**：B 端开放 `LocomotionModeId 0..26` 全动作集；进入跪/爬模式（`5/6/8/14`）时允许放宽或关闭倾斜跳闸（对齐交接包 `--no-tilt-abort`）。
- **`upper_body_pose`（v1.5 新增，可选，默认 `"relaxed"`）**：`"relaxed"` | `"default"`。
  - `"relaxed"`：启用交接包同款上肢固定姿态（站/走/转向时双臂自然微屈防甩臂；深蹲时随 `height` 平滑过渡至 `squat_front`；`motion`、`arm_teleop`、拳击或跪爬激活时自动让出，结束后约 `0.60 s` 余弦柔顺收回）。
- 锁存后须使用**新 `session_id`** `connect` 解锁。

### 2.2 `heartbeat`（5 Hz）
```json
{"type":"heartbeat","session_id":"sess_x","seq":1,"a_ts":1795762990.123}
```

### 2.3 `teleop`（10 Hz，v1.5 扩展 `mode` 与 `height`）
```json
{
  "type": "teleop",
  "session_id": "sess_x",
  "mode": 4,
  "movement": [0, 0, 0],
  "facing": [1, 0, 0],
  "speed": 0.0,
  "height": 0.55
}
```
- `mode`（int，`0..26`，对齐 SONIC `LocomotionModeId`）：
  - **`safe` 档白名单**（`real` 强制，`sim` 默认）：
    - `0` = `IDLE`（站立）
    - `1` = `SLOW_WALK`（慢走，`0.20 ~ 0.65 m/s`；微步模式 `<= 0.30 m/s`）
    - `2` = `WALK`（行走，`0.45 ~ 0.80 m/s`）
    - `4` = `IDLE_SQUAT`（原地深蹲，配合 `height` 无级调高）
  - **`full` 档扩展**（**仅 `backend="sim"` 且 `profile="full"`**）：
    - `3` = `RUN`（跑步，最高 `2.50 m/s`）
    - `5` = `IDLE_KNEEL_TWO_LEGS`、`6` = `IDLE_KNEEL`、`7` = `IDLE_LYING_FACE_DOWN`、`8` = `CRAWLING`、`14` = `ELBOW_CRAWLING`
    - `9` = `IDLE_BOXING`、`10` = `WALK_BOXING`、`11` = `LEFT_PUNCH`、`12` = `RIGHT_PUNCH`、`13` = `RANDOM_PUNCH`、`15` = `LEFT_HOOK`、`16` = `RIGHT_HOOK`
    - `17` = `FORWARD_JUMP`、`18..26` = 风格化行走（`STEALTH_WALK` / `INJURED_WALK` / `LEDGE_WALKING` / `OBJECT_CARRYING` / `STEALTH_WALK_2` / `HAPPY_DANCE_WALK` / `ZOMBIE_WALK` / `GUN_WALK` / `SCARE_WALK`）
  - 若 B 收到当前 `profile` 不允许的 `mode`，**必须拒绝执行**（保持安全 `IDLE` 或上一次合法姿态），并回 `event(teleop_mode_rejected)`。
- `movement`：单位向量 `[x前, y左, z上]`；`facing`：`[cos yaw, sin yaw, 0]`；`speed`：m/s（`0` = 站稳）。
  - `safe` 档：`speed <= 0.80 m/s`（纯侧移建议 `<= 0.45 m/s`），A 端夹取，B 端二次兜底钳位。
- `height`（float，默认 `-1` 不干预）：
  - 当 `mode ∈ {4, 5, 6}` 时生效；`safe` 档严格钳位 `[0.30, 0.80]` m，`full` 档钳位 `[0.20, 0.80]` m。

### 2.4 `arm_teleop`（v1.4，仅 `sim`；10 Hz 仅非零/松键补零帧）
```json
{
  "type": "arm_teleop",
  "session_id": "sess_x",
  "side": "right",
  "elbow_ud": 1.0,
  "elbow_lr": 0.0,
  "speed_scale": 1.0,
  "reset": false
}
```
- 保持 v1.4 约定不变：仅 `sim` 原地站稳（`> 0.5 s`）响应，`real` 回 `arm_teleop_sim_only`；与 `motion` 互斥；行走请求先平滑回零臂姿再释放；复位采用自适应时长 `max(0.5, 1.5 * dist / 0.8)`；断流 `0.5 s` 速率归零并保持目标角。

### 2.5 `motion`（v1.5 挂载交接包挥手资产）
```json
{
  "type": "motion",
  "session_id": "sess_x",
  "action": "play",
  "clip_id": "kit_wave_gentle",
  "speed_scale": 1.0,
  "blend_sec": 0.5
}
```
- **内置挥手资产（来自 `tongrobot_g1_sonic_handover_20261202`）**：
  - `kit_wave_gentle`（默认推荐，4.98 s / 249 帧，原地漂移 8 mm，`sim` 与 `real` 均已验证）
  - `kit_wave_high`（备选高举挥手，3.88 s / 194 帧）
  - **向后兼容别名**：建议 B 端将 `clip_id: "wave"` 自动映射至 `kit_wave_gentle`。
- **执行与安全要求**：
  - 仅 `policy_live && !latched && mode == 0 (IDLE) && 停稳 && !motion_active` 时允许触发，否则回 `motion_rejected`。
  - 复用交接包 `adapt_motion_for_smooth_entry` 平滑起手锚点与 `blend_sec` 收尾；播放期间下肢互锁，收到 `action="cancel"` 或 `estop` 立即平滑/急停中止。

### 2.6 `harness` / `ramp_confirm` / `reset_estop` / `reset` / `stop` / `estop` / `status`
```json
{"type":"harness","session_id":"sess_x","enabled":false}
{"type":"ramp_confirm","session_id":"sess_x"}
{"type":"reset_estop","session_id":"sess_x"}
{"type":"reset","session_id":"sess_x"}
{"type":"stop","session_id":"sess_x"}
{"type":"estop","session_id":"sess_x","reason":"user_click"}
{"type":"status"}
```
- `harness`：仅 `sim`；`real` 回 `harness_sim_only`；`enabled=false` 放绳 / `true` 挂绳。
- `ramp_confirm`：仅 `real` 且 `phase=="wait_confirm"` 时有效（人工现场确认后发送）。
- `reset_estop`：仅 `real` 桥急停锁存时有效（人工确认后发送）；成功回 `estop_reset_done`。

---

## 3. B→A 消息详情

### 3.1 `heartbeat_ack`
```json
{"type":"heartbeat_ack","session_id":"sess_x","seq":1,"a_ts":1795762990.123,"b_ts":1795762990.130}
```

### 3.2 `state`（20 Hz）
```json
{
  "type": "state",
  "session_id": "sess_x",
  "ts": 1795762990.2,
  "mode_machine": 4,
  "arms": {
    "g1_full_body": {"q": [29], "dq": [29]},
    "g1_upper_body": {"q": [17], "dq": [17]}
  },
  "base": {"pos": [0, 0, 0.78], "vel": [0, 0, 0]},
  "imu": {"quat": [1, 0, 0, 0], "omega": [0, 0, 0], "ts": 1795762990.2},
  "tele": {"track_err": 0.099, "track_j": 10, "rej": 0, "age_ms": 2},
  "phase": "rl"
}
```
- `tele`：门禁与安全关键指标（`track_err` 限 `<= 0.25 rad`、`rej` 应为 `0`、`age_ms` 为目标包延迟）。
- `phase`：`starting` | `ramp_start` | `wait_confirm` | `confirm_sent` | `ready_gate` | `rl` | `stopped`（或 `null`）。
- `imu.quat` 为 `[w, x, y, z]`。

### 3.3 `status`（v1.5 扩展能力声明）
```json
{
  "type": "status",
  "session": {
    "session_id": "sess_x",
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
- `profile`、`supported_modes`、`arm_teleop_supported` 均为可选字段（向后兼容 v1.4）；A 端据此动态开放对应档位、深蹲、动作组与挥手按钮。

### 3.4 `event` 全表
统一格式：`{"type":"event","session_id":"...","event":"<name>","ts":...,"data":{...}}`

| event | data | 触发 |
| :-- | :-- | :-- |
| `connected` | `mode, backend` | `observe` 连接成功 |
| `session_started` | `mode, backend` | 客户端子进程启动（预热中） |
| `policy_live` | `mode, backend` | 策略就绪，`teleop`/`arm`/`motion` 生效 |
| `sim_reset_done` | `{}` | `sim` 复位完成 |
| `sim_stack_stopped` | `pids` | `real` connect 自动停本机 sim 栈 |
| `harness_state` | `enabled, pelvis_z` | 每次绳变化（含 B 自动挂绳） |
| `harness_sim_only` / `harness_failed` | `detail` | `real` 无绳 / 挂绳失败 |
| `motion_started` / `motion_done` / `motion_rejected` | `clip_id, duration_sec / status / reason` | 回放开始/结束/拒绝 |
| `arm_teleop_started` / `arm_teleop_rejected` / `arm_teleop_sim_only` | `reason` | 右臂增量接管/拒绝/仅 sim |
| **`teleop_mode_rejected`（v1.5）** | `mode, profile, reason` | 收到当前档位不允许的 `teleop.mode` |
| `ramp_start` | `{}` | `real` hold + 慢速 ramp 起身中 |
| `wait_confirm` | `{}` | `real` ramp 完成保持站姿，**等人工现场确认** |
| `ramp_confirmed` / `ramp_confirm_rejected` | `reason, phase` | 确认接受/拒绝 |
| `ready_gate` | `{}` | 准备门禁通过，RL 接管 |
| `need_estop_reset` / `estop_reset_done` | `{}` | 桥急停锁存需人工复位 / 复位完成 |
| `real_not_enabled` | `{}` | B 端配置未开启真机 |
| `safety_trip` | `detail` | 倾斜/关节超限/速度超限跳闸（锁存） |
| `session_stopped` | `reason` | 会话停止（`a_request`/`a_estop`/`a_heartbeat_timeout`/`a_link_lost`） |
| `client_exit` | `rc` | 客户端子进程退出 |
| `busy` / `video_busy` | `holder_session_id, holder_remote, latched / cam` | 单实例/单相机占用 |
| `session_exists` / `bad_mode` / `bad_backend` / `need_host` / `bad_message` | `detail` | 参数校验失败 |

---

## 4. 安全契约（B 端兜底红线，绝不放宽）

1. **TRT 构建期不阻塞心跳**（独立子进程）。
2. **心跳分阶段超时**：`phase="rl"` 用 **3.0 s**；使能前（`starting`/`ramp_start`/`wait_confirm`/`confirm_sent`/`ready_gate`）用 **30.0 s**。超时 → 停客户端 + 阻尼 + 锁存 + `session_stopped(a_heartbeat_timeout)`。
3. **断流保护**：`teleop` 断流 **1.0 s** 回零站立（不锁存）；`arm_teleop` 断流 **0.5 s** 速率归零保持当前目标角（不锁存）。
4. **倾斜保护**：`gravity_z > -0.5` → 急停 + 中止 `motion` + `safety_trip` + 锁存（仅 `sim` 且 `profile="full"` 玩跪/爬时允许放宽）。
5. **真机硬限制**：`backend="real"` 强制 `profile="safe"`、`mode ∈ {0, 1, 2, 4}`、`speed <= 0.80 m/s`、`height ∈ [0.30, 0.80]`、`pd-target-margin=0`、`track_err <= 0.25 rad`、关节速度保护 `15 rad/s`。
6. **`stop` 不锁存，`estop` 锁存**：`stop` 后可直接重连；`estop` 后需人工 `reset_estop` + 新 `session_id` `connect`。
7. **无线部署前提（真机）**：Orin 端与 B 端无线网卡必须关闭 Wi-Fi Power Save（`power_save off`），防止 100~300 ms 延迟尖峰触发 Bridge 看门狗。

---

## 5. B 端 v1.5 最小适配清单（基于现有 v1.4）

- [ ] **解析 `connect.profile` 与 `connect.upper_body_pose`**：`real` 强制 `safe`；默认 `upper_body_pose="relaxed"`（直接复用交接包 `get_upper_body_preset` / `interpolate_squat_upper_body_pose`）。
- [ ] **放宽 `teleop.mode` 与透传 `teleop.height`**：`safe` 档允许 `{0, 1, 2, 4}` 并钳位 `height ∈ [0.30, 0.80]`；`sim` + `full` 允许 `0..26` 并钳位 `height ∈ [0.20, 0.80]`；越权回 `event(teleop_mode_rejected)`。
- [ ] **挂载交接包挥手 CSV 目录**：加载 `kit_wave_gentle` 与 `kit_wave_high`（兼容别名 `"wave"` → `"kit_wave_gentle"`），通过 `status.available_clips` 暴露，播放复用 `adapt_motion_for_smooth_entry`。
- [ ] **`status` 补充能力字段**：返回 `profile`、`supported_modes`、`available_clips`、`arm_teleop_supported`。

---

## 6. 附录：29 关节序与四元数

29（`g1_full_body.q` 序，Unitree G1 SDK 电机序，rad / rad/s）：
```text
left_hip_pitch left_hip_roll left_hip_yaw left_knee left_ankle left_ankle_roll
right_hip_pitch right_hip_roll right_hip_yaw right_knee right_ankle right_ankle_roll
waist_yaw waist_roll waist_pitch
left_shoulder_pitch left_shoulder_roll left_shoulder_yaw left_elbow
left_wrist_roll left_wrist_pitch left_wrist_yaw
right_shoulder_pitch right_shoulder_roll right_shoulder_yaw right_elbow
right_wrist_roll right_wrist_pitch right_wrist_yaw
```
17（`g1_upper_body.q`）= 上表第 13..29 项（`mj[12..28]`）。`imu.quat` = `[w, x, y, z]`。
