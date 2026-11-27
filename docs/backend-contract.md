# TeleHub · 浏览器 ↔ 平台服务器 A 契约

> v0.2 · 2026-11-27 · 浏览器只与平台服务器 A 通信，字段唯一来源为 [`lib/contract/types.ts`](../lib/contract/types.ts)，错误码定义在 [`lib/contract/codes.ts`](../lib/contract/codes.ts)。
> 续写规则：新增能力在文末追加章节并升版本号；不删改既有字段；废弃字段先标记 deprecated 再下一版移除。
> 本文是概要版，字段级细节以 `lib/contract/types.ts` 与各章节 JSON 片段为准。

---

## 0. 总览

```
浏览器 ⟷ A（平台服务器，HTTPS/WSS） ⟷ B（算力节点执行沙盒，集群内有线） ⟷ C（机器人 G1，ZMQ WiFi ≤20ms）
                 ↑                                      └─ backend=sim ──▶ B headless MuJoCo
                 └─────────── S（全景相机，直连常开）
```

浏览器**只与 A 通信**，不直连 B 或 C。B 的执行/仿真沙盒状态经 A 中转后展示给浏览器，浏览器操作指令也经 A 鉴权与租约校验后转发给 B。

三条平面，互不复用连接：

| 平面 | 传输 | 内容 | 延迟要求 |
|---|---|---|---|
| 控制面 | WebSocket（经 A 中继） | `teleop.cmd` / `teleop.state` / `loco.fsm` / `estop` / `control.*` | 50Hz，端到端 p95 < 100ms |
| 媒体面 | WebRTC (WHEP，经 A 分发) | 第一人称 `ego`（C→B→A）+ 全景 `panorama`（S→A） | 可丢帧，不阻塞控制 |
| 管理面 | REST + SSE（A 提供） | 工位、会话、资产、运行、镜像、预约 | 秒级 |

通用约定：
- 单位：m、m/s、rad、rad/s；角度全部为弧度。
- 坐标系：base 系 x 前 / y 左 / z 上（右手定则，`+wz` 为左转）。
- 时间：毫秒 epoch；时钟偏移由 `ping`/`pong` 估计。
- 所有控制面消息使用统一 `Envelope`：`{ v, type, seq, ts, payload }`；REST 错误统一 `{ code, message, details? }`。
- 幂等：管理面写操作支持 `Idempotency-Key`。

---

## 1. 认证与令牌

- 登录：Auth.js 签发会话 JWT；角色 `admin | operator | viewer`（`viewer` 仅可订阅状态与全景，不可发控与切换 FSM）。
- 控制令牌：由 A 签发，短时有效（如 5 分钟），claims：`sub, role, sessionId, stationId?, backend, exp`。
- A 所有平面校验令牌；A ↔ B 内网鉴权由平台侧维护，不暴露给浏览器。
- 媒体令牌：订阅 WHEP 时携带，绑定 `sessionId`（或 `stationId` 全景只读）与相机。

---

## 2. 控制面（WebSocket）

端点：`wss://<A>/v1/sessions/{sessionId}/control?token=...`

### 2.1 握手

```jsonc
// 浏览器 → A
{
  "v": 2, "type": "hello", "seq": 1, "ts": 1764200000000,
  "payload": { "client": "web/0.2.0", "cmdHz": 50, "resumeSeq": 0 }
}

// A → 浏览器
{
  "v": 2, "type": "hello_ack", "seq": 1, "ts": 1764200000010,
  "payload": {
    "sessionId": "sess_01",
    "backend": "real",                 // "wasm" | "sim" | "real"
    "stationId": "station-g1-01",
    "model": "unitree_g1_dex3",
    "assetRef": { "id": "unitree-g1-dex3", "sha256": "...", "entry": "g1_with_hands.xml" },
    "qposLayout": ["floating_base_x", "floating_base_y", "floating_base_z", "qw", "qx", "qy", "qz", "..."],
    "cameras": [
      { "id": "ego", "label": "第一人称", "path": "C→B→A", "transport": "webrtc", "projection": "rect", "width": 1280, "height": 720, "fps": 30 },
      { "id": "panorama", "label": "全景", "path": "S→A", "transport": "webrtc", "projection": "rect", "width": 1920, "height": 1080, "fps": 30, "alwaysOn": true }
    ],
    "loco": {
      "fsmStates": ["zero_torque", "damp", "stand", "walk", "sit"],
      "limits": { "vx": 0.6, "vy": 0.3, "wz": 0.8, "ax": 1.0, "awz": 2.0 }
    },
    "control": { "holder": "demo", "you": true },
    "estop": { "state": "normal", "hardwareHealthy": true },
    "serverVersions": [2, 2]
  }
}
```

版本不兼容时，A 返回 `error`（`code: "CONTRACT_VERSION_MISMATCH"`）并附带 `serverVersions`。

### 2.2 指令 / 状态（MVP loco-only）

```jsonc
// 浏览器 → A（50Hz）
{
  "v": 2, "type": "teleop.cmd", "seq": 1024, "ts": 1764200001000,
  "payload": {
    "deadman": true,
    "loco": { "vx": 0.30, "vy": 0.00, "wz": 0.20 },
    "speedLevel": 1                    // 0 | 1 | 2
  }
}

// A → 浏览器（30–60Hz）
{
  "v": 2, "type": "teleop.state", "seq": 880, "ts": 1764200001025,
  "payload": {
    "lastCmdSeq": 1024,
    "backend": "real",
    "clock": { "robot": 1764200001010, "b": 1764200001020, "a": 1764200001025 },
    "loco": {
      "fsm": "walk",
      "allowed": ["stand", "damp"],
      "cmdVel": [0.30, 0.00, 0.20],
      "appliedVel": [0.25, 0.00, 0.20],
      "measVel": [0.23, 0.01, 0.19]
    },
    "base": { "pos": [0.4, 0.0, 0.78], "quat": [1, 0, 0, 0], "rpy": [0.01, 0.02, 0.15] },
    "qpos": [],                        // backend=sim 时必传，供 three.js 状态驱动渲染
    "safety": {
      "clamped": ["vx"],
      "attitude": { "roll": 0.01, "pitch": 0.02, "limit": 0.35 },
      "watchdog": { "a_b": "ok", "b_c": "ok" }
    },
    "links": { "a_b": { "rttMs": 0.8 }, "b_c": { "rttMs": 12.4, "loss": 0.0 } },
    "robot": { "battery": 0.78, "tempMaxC": 52, "hardwareEstop": false }
  }
}
```

规则：
- `teleop.cmd` 固定 50Hz；`teleop.state` 30–60Hz。
- `deadman=false` 必须按零速处理；浏览器松手、失焦、隐藏标签页或断连时立即补零并停发。
- 重连后带 `resumeSeq` 握手，会话强制回到 `ready`，须重新按住 `deadman` 使能。

### 2.3 FSM、控制权、急停与事件

```jsonc
// FSM 切换（低频带回执）
{ "v": 2, "type": "loco.fsm", "seq": 1030, "ts": ..., "payload": { "target": "stand", "reqId": "f-1" } }
{ "v": 2, "type": "loco.fsm_ack", "seq": 885, "ts": ..., "payload": { "reqId": "f-1", "ok": false, "code": "FSM_TRANSITION_DENIED", "message": "需先站立" } }

// 控制权
{ "v": 2, "type": "control.request", "seq": ..., "ts": ..., "payload": {} }
{ "v": 2, "type": "control.release", "seq": ..., "ts": ..., "payload": {} }
{ "v": 2, "type": "control.granted", "seq": ..., "ts": ..., "payload": { "holder": "demo" } }
{ "v": 2, "type": "control.revoked", "seq": ..., "ts": ..., "payload": { "holder": null, "reason": "lease_end" } }

// 急停与复位（必须等服务端回执）
{ "v": 2, "type": "estop", "seq": ..., "ts": ..., "payload": { "source": "ui|keyboard|gamepad|auto", "reqId": "e-1" } }
{ "v": 2, "type": "estop_ack", "seq": ..., "ts": ..., "payload": { "reqId": "e-1", "hops": { "a": true, "b": true, "c": true }, "latched": true } }
{ "v": 2, "type": "estop_reset", "seq": ..., "ts": ..., "payload": { "reqId": "r-1", "confirm": true } }
{ "v": 2, "type": "estop_reset_ack", "seq": ..., "ts": ..., "payload": { "reqId": "r-1", "ok": true } }

// 安全拦截、会话状态、系统事件、心跳
{ "v": 2, "type": "safety.intercept", "seq": ..., "ts": ..., "payload": { "rule": "attitude|speed|joint_limit", "hop": "B", "detail": "pitch 0.38 > 0.35", "action": "zero_vel" } }
{ "v": 2, "type": "session.state", "seq": ..., "ts": ..., "payload": { "state": "ready", "reason": "", "since": 1764200000000, "queuePosition": 0 } }
{ "v": 2, "type": "sys.event", "seq": ..., "ts": ..., "payload": { "level": "info|warn|error", "source": "A|B|C", "msg": "..." } }
{ "v": 2, "type": "ping", "seq": ..., "ts": ..., "payload": { "t0": 1764200001000 } }
{ "v": 2, "type": "pong", "seq": ..., "ts": ..., "payload": { "t0": 1764200001000, "tA": 1764200001012 } }
{ "v": 2, "type": "error", "seq": ..., "ts": ..., "payload": { "code": "ESTOP_LATCHED", "message": "急停已锁存" } }
```

---

## 3. 媒体面（WebRTC / WHEP）

- 相机清单来自 `hello_ack.cameras`：
  - `ego`（第一人称，`path: "C→B→A"`，`transport: "webrtc"`）
  - `panorama`（全景，`path: "S→A"`，`transport: "webrtc"`，`alwaysOn: true`）
  - 练手 / 云仿真本地渲染为 `transport: "local_render"`。
- 端点由 A 提供：
  - `GET /v1/sessions/{sessionId}/media` → 返回会话相机 WHEP 地址与媒体令牌
  - `GET /v1/stations/{stationId}/panorama` → 返回工位常开全景 WHEP 地址（未租赁时可只读预览）
- 相机字段包含 `projection: "rect" | "equirect" | "fisheye"`、`alwaysOn?: boolean`。
- 观看延迟单独统计，不与控制闭环延迟混用；媒体不可用返回 `MEDIA_UNAVAILABLE`，不阻塞控制面。

---

## 4. 管理面（REST + SSE，均由 A 提供）

基础路径：`/v1`，Bearer JWT，分页 `?cursor=&limit=`。

### 4.1 工位（Station）与会话（Session）（v0.2 新增）

一个真机会话互斥占用整套工位资源（机器人 + 场景 + 全景 + 边缘节点 B）。

```
GET    /v1/stations                       # Station[]：含状态、占用人、全景配置、机器人在线/电量/FSM
GET    /v1/stations/{stationId}/panorama  # 全景 WHEP 地址
POST   /v1/sessions                       # CreateSessionReq：{backend:"real", stationId} | {backend:"sim", sceneId, robotId}
                                          # 冲突返回 409 { code: "LEASE_CONFLICT", details: { holder, etaS } }
GET    /v1/sessions/{id}                  # Session
GET    /v1/sessions/{id}/events           # SSE：推送 session.state 变更
DELETE /v1/sessions/{id}                  # 结束会话（ending → ended）
POST   /v1/sessions/{id}/estop            # REST 急停兜底（WS 超时/断连时使用）
GET    /v1/sessions/{id}/media            # 会话 WHEP 地址
```

### 4.2 资产

资产分类：`robot | scene | environment | bundle`（bundle 为旧格式整包）。

```
POST   /v1/uploads                 # 分片预签名（代码/模型/资产）
POST   /v1/assets                  # {kind, name, entry, files[], manifest}
GET    /v1/assets?kind=robot       # 列表（含内置）
GET    /v1/assets/{id}
DELETE /v1/assets/{id}
```

组合规则：
- 场景提供物理/渲染选项，机器人提供执行器；机器人顶层 body 保持顶层（free joint 仅挂顶层）。
- 同名对象、同名 default class 拒绝组合并返回原因。

### 4.3 运行（策略评测 / 数采）与镜像

```
POST   /v1/runs
GET    /v1/runs?status=&mode=
GET    /v1/runs/{id}
GET    /v1/runs/{id}/logs/stream   # SSE，?after=<seq>
GET    /v1/runs/{id}/episodes
GET    /v1/runs/{id}/artifacts
POST   /v1/runs/{id}/terminate
POST   /v1/runs/{id}/takeover      # 接管时遥操优先，策略必须暂停
GET    /v1/images
POST   /v1/image-builds
```

### 4.4 旧租赁接口（deprecated）

> ⚠️ **deprecated（v0.2）**：`/v1/compute-plans`、`/v1/robots`、`/v1/leases*`、`/v1/wallet*` 已由 §4.1 的 `/v1/stations` 与 `/v1/sessions` 取代，保留仅为后续计费/多卡调度恢复参考。

---

## 5. 状态枚举汇总

| 域 | 值 |
|---|---|
| `SessionState` | `requested`, `queued`, `allocating`, `preflight`, `ready`, `active`, `estopped`, `ending`, `ended`, `failed` |
| `LocoFsm` | `zero_torque`, `damp`, `stand`, `walk`, `sit` |
| `EstopState` | `normal`, `sending`, `latched`, `resetting`, `hardware_tripped` |
| `LinkHealth` | `ok`, `degraded`, `down`, `unknown` |
| `Media` | `idle`, `connecting`, `live`, `error` |
| `Run` | `draft`, `uploading`, `building`, `queued`, `provisioning`, `running`, `collecting`, `succeeded`, `failed`, `canceled` |

---

## 6. 安全与时序

```text
浏览器触发急停（WS；300ms 超时或断连则同步 POST /v1/sessions/{id}/estop）
  → A 立即锁存并转发 → B 安全停 → C 零速 + damp/stand
  → C ack → B ack → A 下发 estop_ack{hops:{a,b,c}, latched:true} → 浏览器 latched

浏览器长按复位 → estop_reset{reqId, confirm:true}
  → A/B/C 校验硬件急停健康与权限 → estop_reset_ack{reqId, ok:true}
  → 会话回到 ready，仍须重新按住 deadman 使能
```

| 链路 | 检测方 | 建议超时（待唐尧林确认） | 动作 | 前端展示 |
|---|---|---|---|---|
| 浏览器 → A 指令流 | A / B | 200 ms 无 cmd | 零速 | 链路条提示指令中断 |
| A ↔ B | B | 300 ms 心跳丢失 | 安全停 | 链路条 A–B 标红，进入 `estopped` |
| B ↔ C | C | 200 ms | 安全站住 / 阻尼 | 链路条 B–C 标红，进入 `estopped` |
| 安全层拦截 | B | 实时 | 限幅 / 零速 | `safety.intercept` toast + 日志 |

- **软急停是应用层 best-effort，不替代硬件急停**；硬件急停状态只读回传（`robot.hardwareEstop`）。
- 用户镜像为不可信代码：资源限额、网络隔离、运行时注入密钥；令牌不落前端持久存储。

---

## 7. 时延与指标

- 控制闭环延迟由 `teleop.state.lastCmdSeq` 与 `clock` 分段计算；`ping`/`pong` 估计浏览器 ↔ A RTT 与时钟偏移。
- 观看延迟由 WebRTC `getStats()` 估计，仅用于 UI 提示，不混入评测指标。
- B ↔ C WiFi RTT 超过 20ms 时链路条标黄告警。

---

## 8. 浏览器端实现状态（截至 v0.2）

| 能力 | 状态 |
|---|---|
| v0.2 契约类型 / 错误码 | 已接（`lib/contract`） |
| 统一输入采样与 Intent | 已接（`lib/input`） |
| teleop store / 50Hz 循环 / 急停全链路 | 按执行方案接入中 |
| 练手（WASM 运动学 loco + FSM） | 按执行方案接入中 |
| 远程传输（WS）+ mock A 服务 + 会话 SSE | 按执行方案接入中 |
| 媒体面 WHEP（第一人称 + 全景） | 按执行方案接入中 |
| 云仿真（状态驱动 three.js 渲染） | P1 |

---

## 9. 变更记录

- **v0.1（2026-11-26）**：初版。控制面、媒体面、管理面、资产/运行/镜像、真机租赁、积分、安全与时延。
- **v0.2（2026-11-27）**：对齐四层架构（浏览器 ↔ A ↔ B ↔ C + S）；新增 `Session` / `Station` 资源、`loco.fsm`、`control.*`、`estop_ack`、`safety.intercept`、`ego`/`panorama` 媒体路径与安全时序；旧 `/v1/leases` 标记 deprecated。
