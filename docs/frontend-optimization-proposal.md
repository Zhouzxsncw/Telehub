# TeleHub 前端 / 契约优化建议
> 对照依据：《虚实闭环训练场 MVP 建设方案》中的架构详细版（手绘版没有参考） × 当前项目代码 + [backend-contract.md](../docs/backend-contract.md) v0.1
> 视角：前端/遥操（周泽兴）· 目标里程碑 **12 月 4 日（还剩约 1 周）**

---

## 0. 结论速览

| # | 问题 | 建议 |
|---|---|---|
| 1 | **A/B/C 命名和方案对不上**：契约里 A=浏览器、B=服务器、C=机器人；方案里 A=平台服务器、B=4090 算力节点、C=G1、S=固定场景 | 契约全面改成方案的命名；浏览器**只和 A 通信**（HTTPS/WSS），B/C 对前端不可见 |
| 2 | 模式只有「仿真 / 真机」两种，方案要求**三条遥操路** | 改成 **练手（WASM） / 云仿真（B sim） / 真机（B→C）**；第 2、3 条共用同一套 UI 和协议，区别只在 `backend=sim\|real` |
| 3 | 方案要求 MVP **全部只做行走（loco-only）**，现有控制是手臂关节直控、契约是 base+arm+gripper | 指令收敛为 `loco{vx,vy,wz}` + **loco FSM 状态切换**；手臂/夹爪改为按 capability 声明的可选能力 |
| 4 | 急停只在本地弹窗，没有接到任何链路（练手仿真也不会停） | 急停要走「用户→A→B→C」整条链，**逐跳回执**；以服务端状态为准；配齐两级 watchdog 的展示 |
| 5 | 真机租赁按「算力套餐 + 机器人 + 镜像 + 积分」分开选，是公有云的模式；方案要求的是**机器人+场景+全景+边缘一起互斥** | 租约单位改成「**工位 Station**」捆绑；遥操不选算力和镜像；积分和多 GPU 套餐先隐藏 |
| 6 | 全景是「直连 A、常开」，第一人称是「C→B→A」，两路视频来源和延迟都不一样 | 媒体按路径分别建模；**未租赁时也可以看全景预览**；每路视频单独显示延迟 |

---

## 1. 现状 vs 方案：差异对照

| 方案要求 | 当前实现 | 差距 |
|---|---|---|
| 练手：手柄/键盘→MuJoCo WASM，JS，不跑策略，**记录按 schema 传 A** | WASM + 组合资产已完成；控制是 4 个关节直控 | ❌ 不是 loco；❌ 没有录制和上传 |
| 云仿真：浏览器→A→B 沙盒→SDK(sim)→headless MuJoCo；**关节状态推回浏览器，用 three.js 渲染** | 没有 | ❌ 缺「状态驱动渲染」能力（当前渲染器和 WASM 物理绑死在一起） |
| 真机：→SDK(real)→ZMQ/WiFi→C；**双路视频（第一人称+全景）** | 租赁流程用 mock；相机是 CSS 假画面 | ❌ 没有 WS 控制面、WHEP、loco FSM |
| 安全：两级 watchdog、限位/限速/姿态越界当场拦截、网页急停 | 只有本地急停 UI | ❌ 看不到拦截原因、链路状态、急停回执 |
| 租约互斥：机器人+场景+全景+边缘 | 算力/机器人/镜像分开选 | ⚠️ 模型不对 |
| A：预约 / 实验状态机 / 回放 / 场景目录 | 没有预约；状态由前端定时器伪造；数采/评测是占位页 | ⚠️ |

---

## 2. 架构层面建议

### 2.1 前端在整体架构中的位置（建议写进契约第 0 节）

```mermaid
flowchart LR
  subgraph Browser["浏览器（只装浏览器）"]
    IN["输入层 Gamepad/键盘"] --> INT["TeleopIntent 50Hz"]
    INT --> LT["LocalTransport（WASM 练手）"]
    INT --> RT["RemoteTransport（WSS）"]
    LT --> ST["TeleopStore"]
    RT --> ST
    ST --> UI["HUD / 遥测 / 渲染 / 日志"]
  end
  RT <-->|"HTTPS/WSS 控制·状态"| A["平台服务器 A"]
  A <-->|"WHEP 第一人称 + 全景"| UI
  A <-->|"集群内有线"| B["算力节点 B 执行沙盒"]
  B -->|"backend=sim"| SIM["B headless MuJoCo"]
  B -->|"backend=real · ZMQ WiFi ≤20ms"| C["G1 real bridge"]
  S["全景相机 S"] -->|"直连常开"| A
```

要点：
- **浏览器只认 A**。所有 `wss://` 和 WHEP 地址都在 A 上，由 A 中继到 B，前端不需要知道 B/C 的地址。契约标题从「B 端契约」改成 **「浏览器 ↔ 平台服务器 A 契约」**。
- **第 2、3 条路在前端是同一个 `RemoteTransport`**，`hello_ack.backend` 决定渲染方式：sim 用状态驱动 three.js 渲染，real 用 WebRTC 视频 + 状态 HUD。这正好对应方案「策略 sim/real 通用」的思路，前端也做到「sim/real 通用」。

### 2.2 前端模块分层重构

| 层 | 目录建议 | 职责 | 现状 |
|---|---|---|---|
| 输入层 | `lib/input/` | 手柄/键盘 → 统一的 `TeleopIntent{deadman, vx, vy, wz, fsmRequest, estop}`；死区、曲线、速度档、按键映射配置 | 散落在 `SimStage` 渲染循环、`ControlPanel`、`dev/gamepad` 三处，**三处映射互相矛盾** |
| 指令循环 | `lib/teleop/loop.ts` | 固定 50Hz、不依赖 React；失焦/隐藏/断连时补零并停发 | 没有 |
| 传输层 | `lib/teleop/transport/{local,remote}.ts` | 同一接口：`send(cmd)`、`onState`、`estop()`、`close()` | 只有 `lib/sim/bus.ts`，只服务 WASM |
| 状态仓库 | `lib/teleop/store.ts` | 会话状态机、链路健康、遥测、事件；`useSyncExternalStore` | `simBus` + 组件各自 mock |
| 渲染层 | `lib/render/MjcfRenderer` | **只负责「MJCF + qpos → three.js」**；物理引擎可替换（WASM 自己算 / 远端推 qpos） | `SimStage` 把物理、输入、渲染、相机写在一个 580 行的 effect 里 |
| 契约类型 | `contracts/` | 单一来源的 schema（JSON Schema / TypeBox / protobuf 选一种），生成 TS 和 Python pydantic | 只有 markdown |
| Mock | `contracts/mock-server` | 本地 WS/SSE mock：模拟状态、延迟、断线、拦截、急停回执 | `lib/mock.ts` 静态数据 |

> [!TIP]
> 云仿真渲染可以直接**复用 MuJoCo WASM**：加载与 B **同一份 MJCF**（用 `assetRef.sha256` 校验），收到 `qpos` 后只跑 `mj_kinematics`/`mj_forward`、不步进，再交给同一个 `MjcfRenderer`。不需要再写一套 FK，也天然和 B 一致。

### 2.3 练手（WASM）如何做到 loco-only

方案明确写了 WASM「不跑策略」，所以浏览器里的 G1 没法真正靠学出来的步态走路。建议：
- **运动学底盘**：按指令积分 free joint 的位姿（vx/vy/wz → x, y, yaw），腿部用 PD 保持站立姿态（可选：按速度播放预录步态动画）。
- **复用真机的限幅和手感**：使用与真机相同的 `limits`（最大速度、加速度）和同一套按键映射；可选「**模拟延迟**」滑块（0/100/200ms），让用户提前适应真机延迟。
- **FSM 也模拟**：阻尼 → 站立 → 行走 的切换流程与真机一致，练手时就熟悉操作顺序。
- 页面上标明「运动学近似，不代表真机动力学」。
- 录制：按统一的 episode schema 记录 intent/cmd/state，结束后可上传到 A（方案原文「记录按 schema 传 A」）。

---

## 3. 契约 v0.2 修订建议

### 3.1 命名与端点

```
浏览器 ⟷ A（平台服务器，HTTPS/WSS）⟷ B（算力节点，集群内有线）⟷ C（G1，ZMQ over WiFi）
                         ↑ S（全景相机，直连 A，常开）

控制面  wss://<A>/v1/sessions/{sessionId}/control
媒体面  GET  https://<A>/v1/sessions/{sessionId}/media     → WHEP（第一人称）
        GET  https://<A>/v1/stations/{stationId}/panorama  → WHEP（全景，未租赁时也可只读）
管理面  https://<A>/v1/...
```
- 引入统一的 **`Session`（遥操会话）** 资源，`backend: "wasm" | "sim" | "real"`；`Run` 只用于策略任务，`Lease` 只表示资源占用。目前 `runs/{id}/control` 和 `leases/{id}/control` 两套端点合并成一套。
- `hello_ack.mode: sim|real` 改为 `backend`，并增加 `assetRef`（MJCF 版本和哈希）。

### 3.2 会话 / 实验状态机（由 A 维护，前端只订阅）

```mermaid
stateDiagram-v2
  [*] --> requested
  requested --> queued: 资源被占
  requested --> allocating
  queued --> allocating
  allocating --> preflight: B 沙盒就绪 / C 连上
  preflight --> ready: 自检通过（FSM=damp/stand）
  ready --> active: 获得控制权 + deadman
  active --> ready: 松开 deadman / 释放控制权
  active --> estopped: 急停 / watchdog
  ready --> estopped
  estopped --> ready: 复位（服务端确认）
  ready --> ending
  active --> ending
  ending --> ended
  allocating --> failed
  preflight --> failed
```

- `RealProvisioning` 里的假定时器改为订阅 `GET /v1/sessions/{id}/events`（SSE）。
- 每个状态都带 `reason`、`since`，前端统一用一个 `<SessionStatus>` 组件展示。

### 3.3 控制面消息（loco-only）

```jsonc
// 浏览器 → A：50Hz
{ "v":2, "type":"teleop.cmd", "seq":1024, "ts":1764200000000, "payload":{
    "deadman": true,
    "loco": { "vx":0.30, "vy":0.00, "wz":0.20 },   // base 系；死区和曲线已在浏览器端处理
    "speedLevel": 1                                 // 0/1/2，B 端据此再限幅
}}

// FSM 切换（低频、带回执）
{ "type":"loco.fsm", "seq":..., "payload":{ "target":"damp|stand|walk|sit", "reqId":"f-17" } }
{ "type":"loco.fsm_ack", "payload":{ "reqId":"f-17", "ok":false, "code":"FSM_TRANSITION_DENIED", "message":"需先站立" } }

// 控制权（SessionPanel 里已经有「释放/申请控制权」，但契约里没有）
{ "type":"control.request" } / { "type":"control.release" }
{ "type":"control.granted", "payload":{ "holder":"zzx", "until":... } }
{ "type":"control.revoked", "payload":{ "reason":"lease_end|admin_takeover|token_expired" } }
```
- `arm` / `gripper` 保留，但只有 `hello_ack.capabilities` 声明了才会显示，MVP 不声明。
- `hello_ack` 增加 `loco: { fsmStates:[...], limits:{vx,vy,wz, ax, awz} }`，前端的速度条、练手限幅都读这里。

### 3.4 状态消息：补齐前端要展示的内容

```jsonc
{ "type":"teleop.state", "seq":880, "ts":..., "payload":{
    "lastCmdSeq": 1024,
    "backend": "real",
    "clock": { "robot":..., "b":..., "a":... },          // 分段时延计算用
    "loco": {
      "fsm": "walk", "allowed": ["stand","damp"],        // 前端据此启用/禁用 FSM 按钮
      "cmdVel":     [0.30, 0.00, 0.20],                  // 用户请求
      "appliedVel": [0.25, 0.00, 0.20],                  // 安全层限幅后
      "measVel":    [0.23, 0.01, 0.19]                   // 实测
    },
    "base": { "pos":[x,y,z], "quat":[w,x,y,z], "rpy":[r,p,y] },
    "qpos": [ ... ],                                     // 含 free joint 7 维，顺序见 hello_ack.qposLayout
    "safety": {
      "clamped": ["vx"],                                 // 本帧被限速/限位的维度
      "attitude": { "roll":0.03, "pitch":0.05, "limit":0.35 },
      "watchdog": { "a_b":"ok", "b_c":"ok" }
    },
    "links": { "a_b":{ "rttMs":0.8 }, "b_c":{ "rttMs":12.4, "loss":0.0 } },
    "robot": { "battery":0.78, "tempMaxC":52, "hardwareEstop":false }
}}

// 拦截事件：限位/限速/姿态越界被当场拦下时推送，前端弹 toast + 写入日志
{ "type":"safety.intercept", "payload":{ "rule":"attitude|speed|joint_limit", "hop":"B", "detail":"pitch 0.38 > 0.35", "action":"zero_vel" } }
```
- 把 `cmdVel / appliedVel / measVel` 三者分开，是遥操 HUD 最有价值的信息：用户能直接看到「我推了多少、安全层放行了多少、机器人实际走了多少」。
- `qposLayout` + `assetRef` 保证云仿真的 three.js 渲染和 B 端模型一致（对应钟侠骄的一致性测试）。

### 3.5 急停 & 两级 watchdog

```mermaid
sequenceDiagram
  participant U as 浏览器
  participant A as A
  participant B as B 执行沙盒
  participant C as C real bridge
  U->>A: estop（WS；WS 不通则 POST /v1/sessions/{id}/estop）
  A->>B: estop
  B->>C: estop（zero vel + damp/stand）
  C-->>B: ack
  B-->>A: ack{b, c}
  A-->>U: estop_ack{hops:{a:✓,b:✓,c:✓}, latched:true}
  Note over U: UI 逐跳显示回执；任一跳超过 300ms 没回执就标红
```

| 环节 | 检测方 | 建议超时（待唐尧林确认） | 动作 | 前端展示 |
|---|---|---|---|---|
| 浏览器 → A 指令流 | A/B | 200 ms 无 cmd | 零速 | 「指令中断」黄条 |
| A ↔ B | B | 300 ms 心跳丢失 | 安全停 | 链路条 A–B 标红 |
| B ↔ C | C | 200 ms | 安全站住 / 阻尼 | 链路条 B–C 标红 |
| 安全层拦截 | B | 实时 | 限速/零速 | `safety.intercept` toast |

- 前端急停：同时走 WS 和 REST 两条通道；**复位必须等服务端 `estop_reset_ack`**，不能本地解锁；复位后回到 `ready`，仍需重新按 deadman。
- 增加快捷键（如 `Esc` / 空格）和手柄组合键（dev/gamepad 已经定义「Y 长按 1s」，需要真正实现）。
- 练手（WASM）模式也要响应全局急停（当前不响应）。

### 3.6 媒体面

```jsonc
"cameras": [
  { "id":"ego",      "label":"第一人称", "path":"C→B→A", "transport":"webrtc", "projection":"rect" },
  { "id":"panorama", "label":"全景",     "path":"S→A",   "transport":"webrtc", "projection":"rect|equirect|fisheye",
    "alwaysOn":true, "public":"station_viewer" }
]
```
- 命名统一：`head/scene` 改成 `ego/panorama`，和方案的「第一人称 + 全景」对应。
- 全景如果是 360/鱼眼，前端需要用 three.js 球面展开，所以要提前在契约里给出 `projection`。
- 每路视频带 RTP 时间戳，前端分别显示「观看延迟」；与控制延迟分开（v0.1 已有这个原则，保留）。

### 3.7 租约：工位捆绑

```
GET  /v1/stations                 # [{id, robot, scene, panorama, edgeNode, status, holder, nextFreeAt}]
GET  /v1/stations/{id}/schedule   # 预约时间轴
POST /v1/reservations             # {stationId, from, to}（方案里提到 A 负责预约）
POST /v1/sessions                 # {backend:"real", stationId} | {backend:"sim", sceneId, robotId}
```
- 一个 `real` 会话 = 同时互斥占用 机器人 + 场景 + 全景 + 边缘（B）；`sim` 会话只占用 B 沙盒的一个槽位。
- 冲突时返回 `409 LEASE_CONFLICT{holder, etaS}`，前端展示「谁在用、预计多久释放」。

### 3.8 录制 / 回放 schema（三条路统一）

```
episode/
  meta.json      # sessionId, backend, stationId, assetRef, operator, startedAt, contractVersion
  cmd.jsonl      # 原样记录 teleop.cmd
  state.jsonl    # teleop.state（可降采样）
  events.jsonl   # sys.event / safety.intercept / fsm / estop
  video/ego.mp4, video/panorama.mp4   # 由 A 录制，前端不负责
```
WASM 练手由前端生成同样格式的数据并上传：`POST /v1/uploads` → `POST /v1/episodes`。

### 3.9 其他契约补充

- **错误码枚举**：`TOKEN_EXPIRED, LEASE_CONFLICT, ROBOT_OFFLINE, BRIDGE_DOWN, FSM_TRANSITION_DENIED, SAFETY_BLOCKED, ESTOP_LATCHED, CONTRACT_VERSION_MISMATCH …`
- **版本协商**：`hello.v` 不匹配时返回 `CONTRACT_VERSION_MISMATCH` 和服务端支持的版本区间。
- **断线重连**：带 `resumeSeq` 重连；断线期间 B 已经安全停，重连后**强制回到 `ready`**，需要重新使能。
- **旁观者角色**：`viewer` 可以订阅 state 和全景，不能发 cmd；目前 [session.ts](../lib/session.ts#L25) 把角色写死成 admin。
- **双轨文档**：markdown 只写说明，字段以 `contracts/schema` 为准，CI 校验示例 JSON。

---

## 4. 界面展示形式与内容

### 4.1 遥操入口：三选一卡片（替换现在的「仿真 | 真机」切换）

| 卡片 | 说明内容 | 前置条件 | 状态徽标 |
|---|---|---|---|
| 🟢 练手 | 浏览器本地 · 不碰真机 · 免费 | 无 | 随时可用 |
| 🔵 云仿真 | B 端 headless MuJoCo · 与真机同代码路径 | 登录 | B 槽位空闲/排队 |
| 🔴 真机 | 工位 G1 · 双路视频 · 需要租约 | 建议先完成练手 | 工位状态 + **全景缩略图（实时）** |

每张卡片下方画出这条路的**链路简图**（例如 `手柄 → 浏览器 → A → B → C`），让用户明白自己操作的是什么。

### 4.2 真机遥操布局（建议）

```
┌──────────────────────────────────────────────────────────┬───────────────┐
│ 链路条：🎮 ─ 浏览器 ─38ms─ A ─1ms─ B ─12ms─ C   FSM: WALK  │  急停（常驻）   │
├──────────────────────────────────────────────────────────┼───────────────┤
│                                          ┌────────────┐  │ 运动           │
│        第一人称（大画面，WebRTC）          │ 全景 (PiP) │  │  请求/放行/实测 │
│                                          │ 可点击互换  │  │  vx ███▒░ 0.25 │
│  HUD：deadman ● · 速度档 2 · 姿态仪       └────────────┘  │  wz ██▒░░ 0.20 │
│       ⚠ vx 已限幅 0.30→0.25                               │ 姿态仪 roll/pitch│
│                                                          │ 电量/温度       │
├──────────────────────────────────────────────────────────┤ FSM 按钮组      │
│ 事件日志（按来源 浏览器/A/B/C、级别筛选）                   │ 会话/控制权/租约 │
└──────────────────────────────────────────────────────────┴───────────────┘
```
- **第一人称做主画面 + 全景画中画**，两者可以互换；现在两路是等分的 `cam-grid`，遥操时视线容易分散。
- **HUD 叠加在视频上**：deadman、FSM、速度档、限幅提示、视频延迟，操作时不需要看侧栏。
- **FSM 按钮组**：只启用 `state.loco.allowed` 里的按钮；「站立」等危险切换需要二次确认，并提示「确认现场无人」。

### 4.3 链路健康条（新组件，强烈建议做）
12/4 联调时最有用：一眼看出是哪一跳出问题。每段显示 RTT/丢包，颜色阈值：B–C 超过 20ms 变黄（方案指标），watchdog 触发变红；悬停显示该段的检测方和超时动作。

### 4.4 预检清单（`preflight` 阶段）
连上之后、允许使能之前，逐项打勾：
1. 手柄已识别并完成死区校准（把 `/dev/gamepad` 页面的能力嵌进来）
2. 浏览器 → A RTT < 阈值
3. 第一人称 / 全景视频都已 live
4. 机器人 FSM = damp/stand，电量 > 阈值，硬件急停正常
5. 急停自测（点一次急停 → 收到全链路回执 → 复位）
6. 勾选「已通过全景确认现场安全」

### 4.5 云仿真页
- 主画面：状态驱动的 three.js（复用 `MjcfRenderer`），角标显示 `backend=sim · B sim time · 状态延迟`。
- 和真机页**布局完全一致**（链路条只到 B），让用户把云仿真当作真机的彩排。
- 可选（P2）：**一致性对比视图**，同一段 cmd 回放分别在 WASM 和 B sim 中运行，用半透明「幽灵」叠加显示，用于一致性测试。

### 4.6 练手页
- 去掉「W/S 肩部前后」这类关节映射，改成和真机**同一套 loco 映射**（WASD = 前后/转向，Q/E = 横移，Shift = deadman）。
- 保留现有的「场景 + 机器人组合」能力，但默认选中 **G1 + 工位同款场景**（来自 A 的场景目录），让练手和真机场景一致。
- 结束时显示本次统计（时长、急停次数、碰撞），并提供「上传录制」入口。

### 4.7 其他页面
| 页面 | 建议 |
|---|---|
| 设备 → **工位** | 卡片式：全景缩略图、机器人在线/电量/FSM、当前占用人、预约时间轴、「去遥操」按钮 |
| 数采 / 评测（目前是占位） | MVP 合并成 **「数据 / 回放」**：会话列表 → 回放页（视频 + 3D 状态回放 + cmd/vel 曲线 + 事件时间轴同步拖动） |
| 任务（策略） | 12/4 之后再做；增加「同一镜像 sim 评测通过 → 一键晋级真机」，体现「策略 sim/real 通用」 |
| StatusBar | 改为显示真实值：当前会话的指令 Hz（实测）、控制 RTT、视频延迟；去掉写死的「GPU 池 3/8」 |

### 4.8 建议先收起的内容（与 MVP 不符或过早）
- 算力套餐（4090/A10/A100）选择：MVP 只有一台 4090，遥操也不需要用户选算力。
- 遥操时选运行时镜像：遥操执行器由平台提供；镜像只在提交策略时需要。
- 积分 / 充值 / 计费明细：可以保留代码，用 feature flag 关掉；如果需要，只保留「本次时长」。
- TopBar 的「演示环境 / local / 演示数据」标签：改成显示环境名（dev/staging/field）和契约版本。

---

## 5. 代码层问题清单

| 文件 | 问题 | 建议 |
|---|---|---|
| [TeleopWorkspace.tsx](../components/teleop/TeleopWorkspace.tsx#L117-L441) | 一个组件同时管理 sim 和 real 的所有状态（440 行） | 拆成 `PracticeRoute / RemoteRoute` + store |
| [TeleopWorkspace.tsx](../components/teleop/TeleopWorkspace.tsx#L40-L54) | `REAL_CAMERAS` 写死 | 读取 `hello_ack.cameras` |
| [SimStage.tsx](../components/sim/SimStage.tsx#L270-L344) | 输入处理写在渲染循环里；按正则猜关节分组；映射和 `dev/gamepad` 不一致 | 移到 `lib/input` 统一处理；渲染层与物理层拆开 |
| [useGamepad.ts](../components/teleop/useGamepad.ts#L17-L48) | 用 setState 轮询，100–150ms，StatusBar 和 ControlPanel 各开一个定时器 | 一个全局 rAF 采样 + 外部 store；指令发送和 React 渲染解耦 |
| [EstopButton.tsx](../components/shell/EstopButton.tsx#L48) | 只改本地状态；本地长按就能复位；WASM 仿真也不会停 | 接入 transport；等服务端回执；全局响应 |
| [RealProvisioning.tsx](../components/teleop/RealProvisioning.tsx#L21-L46) | 进度靠假定时器推进 | 订阅会话 SSE |
| [ControlPanel.tsx](../components/teleop/ControlPanel.tsx#L6-L15) | 真机模式的手臂/夹爪数值写死；练手模式是关节映射 | 换成 loco 速度条 + FSM + 速度档 |
| [TelemetryPanel.tsx](../components/teleop/TelemetryPanel.tsx#L97-L114) | 「等待真机媒体面」混淆了控制面和媒体面 | 按 3.4 的字段重新设计 |
| [SessionPanel.tsx](../components/teleop/SessionPanel.tsx#L13) | 释放控制权只是本地切换；令牌剩余时间是 mock | 接 `control.*` 消息 |
| [StatusBar.tsx](../components/shell/StatusBar.tsx) | 50Hz、GPU 池等数值写死 | 读 store |
| [modules.ts](../lib/modules.ts) | 7 个模块里有 2 个是空占位 | 按 4.7 收敛 |
| 项目整体 | **没有 git 仓库**；契约没有可校验的 schema | `git init`；建 `contracts/` |

> [!NOTE]
> Gamepad API 只在安全上下文（HTTPS 或 localhost）下可用，A 部署时必须启用 HTTPS（方案里本来就写了用户↔A 走 HTTPS/WSS，这里只是提醒前端联调环境也要满足）。

---

## 6. 12/4 前端排期建议（降级目标 = 只完成第 1、3 条路）

| 优先级 | 内容 | 依赖 |
|---|---|---|
| **P0** | 输入层统一 + 50Hz 指令循环 + loco 映射 | 无 |
| **P0** | 练手：G1 运动学 loco + FSM 模拟 + 响应急停 | 无 |
| **P0** | `RemoteTransport`（WS）+ mock server；真机页：FSM、速度、HUD、链路条 | 黄浩：A 的 WS 中继端点 |
| **P0** | 双路 WHEP 播放（第一人称 + 全景）+ 各自延迟 | 黄浩：媒体中继 / 全景接入 |
| **P0** | 急停全链路 + 回执展示 | 唐尧林：B/C 的急停回执 |
| P1 | 云仿真：状态驱动渲染（复用 WASM 做运动学） | 钟侠骄：状态推送协议 + MJCF 资产 |
| P1 | 预检清单、工位卡片、全景预览 | — |
| P2 | 录制上传、回放页、一致性对比、预约、积分、策略晋级 | — |

---

## 7. 需要找其他人对齐的问题

1. **黄浩（A）**：会话 / 租约 / 预约的资源模型是否按「工位捆绑」来？WS 由 A 直接中继到 B，还是 A 只签发令牌、浏览器直连 B（会影响「浏览器只认 A」这一条）？
2. **唐尧林（B/C）**：G1 loco FSM 的状态名和允许的切换；各级 watchdog 的超时具体数值；`appliedVel` 和拦截事件能不能从 B 推上来？
3. **钟侠骄（仿真）**：状态推送频率、`qpos` 布局和 `assetRef`；浏览器能否拿到与 B **完全一致**的 MJCF？
4. **唐康（集成）**：mock server 能否复用为故障注入工具（断 A–B、断 B–C、加延迟），在前端验证每种故障下 UI 的表现？
5. 全景相机是普通广角还是 360/鱼眼？未租赁用户能不能看到全景（涉及隐私和权限）？
6. 契约用哪种 schema 格式作为唯一来源（JSON Schema / protobuf）？前后端谁来维护？
