# TeleHub · B 端契约

> v0.1 · 2026-11-26 · A 端（网页）与 B 端（服务器）的唯一接口依据。
> 续写规则：新增能力在文末追加章节并升版本号；不删改既有字段；废弃字段先标记 deprecated 再下一版移除。
> 本文是概要版，字段级细节以各章节的 JSON 片段为准；A 端已实现/仍为 mock 的项见第 8 节。

---

## 0. 总览

```
A（浏览器） ⟷ B（服务器） ⟷ C（机器人）
                    ↕ tongrobot（私有 bridge，仅内网）
```

三条平面，互不复用连接：

| 平面 | 传输 | 内容 | 延迟要求 |
|---|---|---|---|
| 控制面 | WebSocket | teleop.cmd / teleop.state / estop | 50Hz，端到端 p95 < 100ms |
| 媒体面 | WebRTC (WHEP) | 第一/第三视角 RGB | 可丢帧，不阻塞控制 |
| 管理面 | REST + SSE | 资产、运行、镜像、设备、租赁、积分 | 秒级 |

通用约定：
- 单位：m、m/s、rad、rad/s；角度全部为弧度。
- 坐标系：base 系 x 前 / y 左 / z 上；手臂末端速度用 **base 系**，不用末端系。
- 时间：毫秒 epoch；时钟偏移由 ping/pong 估计。
- 所有消息带 `v`（契约版本）、`seq`、`ts`；错误统一 `{ code, message, details }`。
- 幂等：管理面写操作支持 `Idempotency-Key`。

---

## 1. 认证与令牌

- 登录：Auth.js 签发会话 JWT；角色 `admin | operator | viewer`。
- 控制令牌：登录后由 A 端 `/api/control-token` 签发，5 分钟有效，claims：`sub, role, deviceId/leaseId, runId, exp`。
- B 端所有平面校验令牌；后续升级为 RS256 + JWKS，B 端用公钥验签，不共享密钥。
- 媒体令牌：订阅 WHEP 时携带，绑定 run/lease 与相机。

---

## 2. 控制面（WebSocket）

端点：`wss://<b>/v1/runs/{runId}/control?token=...`（真机租赁时用 `/v1/leases/{leaseId}/control`）。

### 2.1 握手

```jsonc
// A → B
{ "v":1, "type":"hello", "seq":1, "ts":1732600000000,
  "payload":{ "client":"web/0.1", "cmdHz":50 } }

// B → A
{ "v":1, "type":"hello_ack", "seq":1, "ts":1732600000000,
  "payload":{
    "deviceId":"sim-01", "model":"unitree_g1_dex3", "mode":"sim|real",
    "jointOrder":["..."],                      // 显式声明，禁止约定俗成
    "cameras":[
      {"id":"head","label":"第一视角","kind":"rgb","width":1280,"height":720,"fps":30,"transport":"local_render|webrtc"},
      {"id":"scene","label":"第三视角","kind":"rgb","width":1920,"height":1080,"fps":30,"transport":"webrtc"}
    ],
    "capabilities":{"base":true,"arms":["left","right"],"gripper":"dex3"},
    "limits":{"vx":0.4,"wz":0.8,"arm":0.15},
    "estop":{"latched":false,"hardwareHealthy":true}
  }}
```

### 2.2 指令 / 状态

```jsonc
{ "type":"teleop.cmd", "seq":1024, "ts":..., "payload":{
    "deadman":true,
    "base":{"vx":0.20,"vy":0.0,"wz":0.0},
    "arm":{"side":"both","twist":{"x":0.03,"y":0,"z":0}},
    "gripper":{"left":0.6,"right":0.0}
}}

{ "type":"teleop.state", "seq":880, "ts":..., "payload":{
    "lastCmdSeq":1024,                 // A 端据此计算控制延迟
    "q":[...], "qd":[...],
    "base":{"pose":[x,y,yaw]},
    "arm":{"left":{"pos":[..],"vel":[..]},"right":{...}},
    "gripper":{"left":0.6,"right":0.0},
    "estop":false,
    "health":{"loopHz":60,"bridge":"tongrobot"}
}}
```

规则：
- `teleop.cmd` 固定 50Hz；`teleop.state` 30–60Hz。
- 设备侧看门狗：200ms 未收到 cmd → 零速。
- `deadman=false` 必须按零速处理；A 端松手时也会补发零指令。
- 断连、失焦、手柄断开 → A 端补零并停止发送。

### 2.3 急停与事件

```jsonc
{ "type":"estop",       "payload":{"source":"ui|xbox|deadman_timeout","ts":...} }
{ "type":"estop_reset", "payload":{"confirm":true} }
{ "type":"sys.event",   "payload":{"level":"info|warn|error","source":"teleop","msg":"..."} }
{ "type":"ping" } / { "type":"pong", "ts":... }   // 1Hz，用于 RTT 与时钟偏移
```

- 急停锁存，恢复后仍需重新使能。
- **软急停是应用层 best-effort，不替代硬件急停**；硬件急停状态由 B 端只读回传（`health.hardwareEstop`）。

---

## 3. 媒体面（WebRTC / WHEP）

- 相机清单来自 `hello_ack.cameras`；真机为 `transport:"webrtc"`，仿真为 `local_render`（浏览器内渲染，不占带宽）。
- B 端为每个相机提供 WHEP 播放地址（或一次性令牌）：`GET /v1/runs/{id}/media` / `GET /v1/leases/{id}/media`。
- 媒体流带时间戳；观看延迟单独统计，不与策略闭环延迟混用。
- 相机不可用时返回明确错误码，A 端显示“媒体面连接中”。

---

## 4. 管理面（REST + SSE）

基础：`/v1`，Bearer JWT，分页 `?cursor=&limit=`。

### 4.1 资产

资产分类：`robot | scene | environment | bundle`（bundle 为旧格式整包）。

```
POST   /v1/uploads                 # 分片预签名（代码/模型/资产）
POST   /v1/assets                  # {kind, name, entry, files[], manifest}
GET    /v1/assets?kind=robot       # 列表（含内置）
GET    /v1/assets/{id}
DELETE /v1/assets/{id}
```

资产清单 `telehub.yaml`（随资产提交）：

```yaml
schema: 1
name: unitree-g1-dex3
kind: robot
entry: g1_with_hands.xml
assets:
  meshdir: assets
cameras:
  head: { body: head_link, offset: [0.12, 0, 0.02] }
control:
  root: pelvis
  arm: [left_shoulder_pitch_joint, left_shoulder_roll_joint, left_shoulder_yaw_joint, left_elbow_joint]
  gripper: [left_hand_thumb_0_joint, "..."]
resources: { gpu: 1, cpu: 4, mem: 16Gi }
```

组合规则：
- 场景 + 机器人组合；**场景**提供物理/渲染选项，**机器人**提供执行器。
- 机器人顶层 body 必须保持顶层（free joint 只能挂顶层），组件不做外层包裹。
- 同名对象、同名 default class 拒绝组合并返回原因。
- 网格路径解析到 VFS；环境资产叠加待定。

### 4.2 运行（策略评测 / 数采）

```
POST   /v1/runs                    # {name, mode: sim_eval|real_eval, deviceId, episodes,
                                   #  image:{kind:"build"|"registry", baseImage?, contextUploadId?,
                                   #        modelAssetIds?, imageRef?, pullSecret?}, manifest, resources}
GET    /v1/runs?status=&mode=
GET    /v1/runs/{id}
GET    /v1/runs/{id}/logs/stream   # SSE，?after=<seq>
GET    /v1/runs/{id}/episodes
GET    /v1/runs/{id}/artifacts
POST   /v1/runs/{id}/terminate
POST   /v1/runs/{id}/takeover      # 接管时遥操优先，策略必须暂停
```

状态：`draft | uploading | building | queued | provisioning | running | collecting | succeeded | failed | canceled`。

### 4.3 镜像

```
GET  /v1/images
POST /v1/image-builds
```

基础镜像 `telehub/base:<ver>` 内含 CUDA/PyTorch、MuJoCo、ROS2、bridge SDK、日志/指标 shim。
即使使用自有 registry 镜像，也必须提供 `telehub.yaml`。

### 4.4 算力、机器人与真机租赁

```
GET  /v1/compute-plans             # [{id, gpu, vram, pointsPerHour, queue}]
GET  /v1/robots                    # [{id, model, scene, location, pointsPerHour, queue, hardwareEstop}]
POST /v1/leases                    # {computePlanId, robotId, image, pointsCeiling?}
GET  /v1/leases/{id}               # {status, queuePosition, etaS, rate, startedAt, pointsUsed, estop}
GET  /v1/leases/{id}/events        # SSE：排队/准备进度
DELETE /v1/leases/{id}             # 结束并结算
GET  /v1/leases/{id}/media         # WHEP 地址
```

准备阶段事件：`queued → allocating → pulling_image → connecting_robot → loading_media → ready`，失败进入 `failed`。
- 计费从 `ready` 开始，按秒计费；最低 10 分钟。
- 结束租赁后媒体与控制立即失效。
- 硬件急停状态只读回传；软急停不可替代。

### 4.5 积分（余额）

统一用积分计价，**1 元 = 1 积分**；A 端价格显示为 `积分/h`。

```
GET  /v1/wallet                    # {points, currency:"CNY", ratio:1}
POST /v1/wallet/recharge           # {amount, currency:"CNY"} → {points, ledgerId}
GET  /v1/wallet/ledger?cursor=
```

- 租赁前校验 `points >= 最低起步积分`；不足则 A 端禁用启动并提示充值。
- 扣费与结算在 B 端完成（按秒，最低 10 分钟）；A 端只展示预计与已用。
- 充值/扣费需幂等；所有积分变动写 ledger。

### 4.6 事件与审计

- `sys.event` 贯穿控制面与 SSE；管理面事件用于构建/租赁/计费。
- 审计：登录、接管、急停、租赁开始/结束、任务终止（可选 `GET /v1/audit`）。

---

## 5. 状态枚举汇总

| 域 | 值 |
|---|---|
| Run | draft, uploading, building, queued, provisioning, running, collecting, succeeded, failed, canceled |
| Lease | queued, allocating, pulling_image, connecting_robot, loading_media, ready, ending, ended, failed |
| Media | idle, connecting, live, error |
| E-stop | normal, latched, hardware_tripped |

---

## 6. 安全

- 软急停 best-effort；真机必须有硬件急停回路。
- 用户镜像是不可信代码：资源限额、网络隔离、运行时注入密钥，禁止烤进镜像。
- 控制令牌短时效、绑定设备/租约；媒体令牌单独签发。
- 控制面限速与序列校验；异常序列/超时立即零速。
- 日志与审计不记录密钥；令牌不落前端持久存储。

---

## 7. 时延与指标

- 控制闭环：相机 → B 端策略 → 下发 → 设备，p50/p95 记入运行报告。
- 观看延迟：媒体到浏览器，仅用于 UI 提示，不混入评测指标。
- `teleop.state.lastCmdSeq` 用于控制延迟；`ping/pong` 估计 RTT 与时钟偏移。

---

## 8. A 端实现状态（截至 v0.1）

| 能力 | 状态 |
|---|---|
| 登录 / 会话 / 角色 | 已接（演示 cookie，Auth.js 待替换） |
| 遥操控制台双视角 + 手柄/键盘 | 已接（仿真本地；真机为占位） |
| MuJoCo WASM 仿真 + 场景/机器人组合 | 已接（本地） |
| 资产上传/分类/预览（含 G1+Dex3-1） | 已接（IndexedDB / 内置） |
| 仿真会话确认与计时门控 | 已接 |
| 真机租赁流程（算力/机器人/镜像/积分/排队/租赁条） | 已接（数据 mock） |
| 积分钱包（1:1、默认 0、本地充值） | 已接（localStorage，待接 B 端） |
| 管理面 REST/SSE | 未接 |
| 媒体面 webrtc | 未接 |
| 控制面 WS | 未接（仿真为本地适配） |

---

## 9. 变更记录

- **v0.1（2026-11-26）**：初版。控制面、媒体面、管理面、资产/运行/镜像、真机租赁、积分、安全与时延。