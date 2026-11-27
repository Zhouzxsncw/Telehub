# TeleHub 前端执行方案（12/4 里程碑）

> 依据：[frontend_optimization_proposal.md](./frontend-optimization-proposal.md)
> 已确认的前提：浏览器**只和 A 通信**；B 的沙盒经 A 中转后展示给浏览器，也经 A 接受操作；积分 / 算力套餐 / 镜像选择**已用开关隐藏**（[features.ts](../lib/features.ts)）。
> 范围：第 1 条路（练手）+ 第 3 条路（真机）是 P0，第 2 条路（云仿真）是 P1。全部只做行走（loco-only）。

---

## 0. 约定（先读）

### 0.1 分支与提交
- 在 `feat/mvp-teleop` 分支上开发，**每个阶段至少一个提交**，提交信息以阶段编号开头，例如 `P1: input layer`。我检查时会按提交逐个看。
- 每次提交前必须通过：`npx tsc --noEmit && npm run build`。

### 0.2 目标目录结构（✚ 新建 / ✎ 修改 / ✖ 删除）

```
contracts/
  ✚ README.md                  契约说明，字段以 lib/contract/types.ts 为准
docs/
  ✎ backend-contract.md        升级到 v0.2（阶段 0）
lib/
  contract/
    ✚ types.ts                 v2 全部消息与资源类型（唯一来源）
    ✚ codes.ts                 错误码枚举
  input/
    ✚ mapping.ts               手柄 / 键盘按键表
    ✚ sampler.ts               rAF 采样手柄 + 键盘 → 原始输入（外部 store）
    ✚ intent.ts                原始输入 → TeleopIntent（死区、曲线、速度档、边沿事件）
    ✚ useInput.ts              React hook（只用于展示）
  teleop/
    ✚ store.ts                 会话 / 链路 / 遥测 / 事件 / 急停 统一 store
    ✚ loop.ts                  50Hz 指令循环（与 React 解耦）
    ✚ estop.ts                 急停入口（触发、复位、回执）
    transport/
      ✚ types.ts               Transport 接口
      ✚ local.ts               练手（WASM）
      ✚ remote.ts              WSS → A（sim / real 共用）
  sim/
    ✎ engine.ts                增加 qpos / qvel / forward 读写
    ✚ practice.ts              练手控制器：运动学底盘 + FSM 模拟
  render/
    ✚ MjcfRenderer.ts          从 SimStage 抽出：MuJoCo 模型 → three.js，按 qpos 更新
  media/
    ✚ whep.ts                  WHEP 播放客户端
  api/
    ✚ client.ts                调 A 的 REST 封装（base URL、错误码、mock 开关）
    ✚ sessions.ts / stations.ts
  ✎ features.ts                增加开关
  ✎ modules.ts                 收敛导航
  ✎ session.ts                 角色不再写死
components/teleop/
  ✚ RoutePicker.tsx            三路入口卡片
  ✚ PracticeRoute.tsx          练手容器
  ✚ RemoteRoute.tsx            云仿真 / 真机容器（共用）
  ✚ LinkBar.tsx                链路健康条
  ✚ Hud.tsx                    视频 / 画面上的叠加信息
  ✚ FsmBar.tsx                 FSM 按钮组
  ✚ LocoPanel.tsx              替代 ControlPanel：速度条 + 速度档
  ✚ Preflight.tsx              预检清单
  ✚ MediaView.tsx              WHEP 视频 + 主画面/画中画互换
  ✚ StateView.tsx              状态驱动渲染（云仿真）
  ✎ TeleopWorkspace.tsx        只保留路由选择和布局（目标 < 150 行）
  ✎ TelemetryPanel.tsx / EventLog.tsx / SessionPanel.tsx / LeaseBanner.tsx / RealRental.tsx / RealProvisioning.tsx
  ✖ ControlPanel.tsx、CameraPanel.tsx、Robot.tsx（假画面）、useGamepad.ts（被 lib/input 替代）
components/sim/
  ✎ SimStage.tsx               只保留资产预览（assets 页用），去掉输入逻辑
components/shell/
  ✎ EstopButton.tsx / StatusBar.tsx / TopBar.tsx
scripts/
  ✚ mock-a.mjs                 本地模拟 A：REST + SSE + WS，可注入故障
```

### 0.3 环境变量（新建 `.env.example`，并提交）

```bash
NEXT_PUBLIC_A_HTTP=            # 留空 = 同源（生产环境前端就部署在 A 上）
NEXT_PUBLIC_A_WS=              # 留空 = 由当前页面地址推导 wss://<host>
NEXT_PUBLIC_MOCK=1             # 1 = 连 scripts/mock-a.mjs
# 开发时：NEXT_PUBLIC_A_HTTP=http://localhost:8787  NEXT_PUBLIC_A_WS=ws://localhost:8787
```

---

## 阶段 0 · 契约 v0.2（预计 0.5 天）

### 0-1 升级 `docs/backend-contract.md`
按以下要求修改（不删除 v0.1 的原则性条款）：

| 章节 | 修改 |
|---|---|
| 标题 / 总览 | 「B 端契约」改为 **「浏览器 ↔ 平台服务器 A 契约」**；画出 `浏览器 ⟷ A ⟷ B ⟷ C`，并加上 `S → A` 全景；写明浏览器只认 A |
| §1 认证 | 控制令牌由 A 签发，claims 改为 `sub, role, sessionId, stationId?, backend, exp` |
| §2 控制面 | 端点 `wss://<A>/v1/sessions/{sessionId}/control`；消息按下面 0-2 的类型重写；新增 `loco.fsm / loco.fsm_ack / control.* / estop_ack / estop_reset_ack / safety.intercept` |
| §3 媒体面 | 相机 `ego`（C→B→A）和 `panorama`（S→A，常开）；字段 `path / projection / alwaysOn` |
| §4 管理面 | 新增 `Session`、`Station` 资源；`/v1/leases` 标记 deprecated，由 `/v1/sessions` 代替 |
| §5 状态枚举 | 新增 SessionState、LocoFsm |
| 新增 §安全时序 | 急停时序图 + watchdog 表（超时数值标注「待唐尧林确认」） |
| §8 实现状态 | 按本方案更新 |
| §9 变更记录 | v0.2 条目 |

### 0-2 新建 `lib/contract/types.ts`（照抄后可微调字段名，但要和文档一致）

```ts
export const CONTRACT_VERSION = 2;

export type Backend = "wasm" | "sim" | "real";
export type Role = "admin" | "operator" | "viewer";

export type SessionState =
  | "requested" | "queued" | "allocating" | "preflight"
  | "ready" | "active" | "estopped" | "ending" | "ended" | "failed";

export type LocoFsm = "zero_torque" | "damp" | "stand" | "walk" | "sit";
export type EstopState = "normal" | "sending" | "latched" | "resetting" | "hardware_tripped";
export type LinkHealth = "ok" | "degraded" | "down" | "unknown";

export type Envelope<T extends string, P> = { v: number; type: T; seq: number; ts: number; payload: P };

// ---------- 浏览器 → A ----------
export type HelloMsg   = Envelope<"hello", { client: string; cmdHz: number; resumeSeq?: number }>;
export type CmdMsg     = Envelope<"teleop.cmd", {
  deadman: boolean;
  loco: { vx: number; vy: number; wz: number };   // base 系，m/s、rad/s
  speedLevel: 0 | 1 | 2;
}>;
export type FsmReqMsg  = Envelope<"loco.fsm", { target: LocoFsm; reqId: string }>;
export type ControlReqMsg = Envelope<"control.request" | "control.release", Record<string, never>>;
export type EstopMsg   = Envelope<"estop", { source: "ui" | "keyboard" | "gamepad" | "auto"; reqId: string }>;
export type EstopResetMsg = Envelope<"estop_reset", { reqId: string; confirm: true }>;
export type PingMsg    = Envelope<"ping", { t0: number }>;
export type ClientMsg = HelloMsg | CmdMsg | FsmReqMsg | ControlReqMsg | EstopMsg | EstopResetMsg | PingMsg;

// ---------- A → 浏览器 ----------
export type CameraSpec = {
  id: "ego" | "panorama" | string;
  label: string;
  path: string;                       // "C→B→A" | "S→A"
  transport: "webrtc" | "local_render";
  projection: "rect" | "equirect" | "fisheye";
  width: number; height: number; fps: number;
  alwaysOn?: boolean;
};
export type LocoLimits = { vx: number; vy: number; wz: number; ax: number; awz: number };

export type HelloAckMsg = Envelope<"hello_ack", {
  sessionId: string; backend: Backend; stationId?: string;
  model: string;
  assetRef?: { id: string; sha256: string; entry: string };
  qposLayout?: string[];              // 含 free joint 7 维的名字顺序
  cameras: CameraSpec[];
  loco: { fsmStates: LocoFsm[]; limits: LocoLimits };
  control: { holder: string | null; you: boolean };
  estop: { state: EstopState; hardwareHealthy: boolean };
  serverVersions: [number, number];   // 支持的契约版本区间
}>;

export type TeleopStatePayload = {
  lastCmdSeq: number;
  backend: Backend;
  clock: { robot?: number; b?: number; a: number };
  loco: {
    fsm: LocoFsm; allowed: LocoFsm[];
    cmdVel: [number, number, number];
    appliedVel: [number, number, number];
    measVel: [number, number, number];
  };
  base: { pos: [number, number, number]; quat: [number, number, number, number]; rpy: [number, number, number] };
  qpos?: number[];
  safety: {
    clamped: ("vx" | "vy" | "wz")[];
    attitude: { roll: number; pitch: number; limit: number };
    watchdog: { a_b: LinkHealth; b_c: LinkHealth };
  };
  links: { a_b?: { rttMs: number }; b_c?: { rttMs: number; loss: number } };
  robot?: { battery: number; tempMaxC: number; hardwareEstop: boolean };
};
export type StateMsg = Envelope<"teleop.state", TeleopStatePayload>;

export type FsmAckMsg = Envelope<"loco.fsm_ack", { reqId: string; ok: boolean; code?: string; message?: string }>;
export type ControlMsg = Envelope<"control.granted" | "control.revoked", { holder: string | null; reason?: string }>;
export type EstopAckMsg = Envelope<"estop_ack", { reqId: string; hops: { a: boolean; b: boolean; c?: boolean }; latched: boolean }>;
export type EstopResetAckMsg = Envelope<"estop_reset_ack", { reqId: string; ok: boolean; code?: string }>;
export type SafetyMsg = Envelope<"safety.intercept", { rule: "attitude" | "speed" | "joint_limit"; hop: "B" | "C"; detail: string; action: string }>;
export type SessionMsg = Envelope<"session.state", { state: SessionState; reason?: string; since: number; queuePosition?: number }>;
export type SysEventMsg = Envelope<"sys.event", { level: "info" | "warn" | "error"; source: "A" | "B" | "C"; msg: string }>;
export type PongMsg = Envelope<"pong", { t0: number; tA: number }>;
export type ErrorMsg = Envelope<"error", { code: string; message: string; details?: unknown }>;
export type ServerMsg = HelloAckMsg | StateMsg | FsmAckMsg | ControlMsg | EstopAckMsg | EstopResetAckMsg
  | SafetyMsg | SessionMsg | SysEventMsg | PongMsg | ErrorMsg;

// ---------- 管理面资源 ----------
export type Station = {
  id: string; robotModel: string; scene: string; location: string;
  status: "idle" | "busy" | "offline" | "maintenance";
  holder: string | null; queue: number; etaS?: number;
  panorama: CameraSpec;
  robot: { online: boolean; battery?: number; fsm?: LocoFsm };
};
export type Session = {
  id: string; backend: Backend; stationId?: string; sceneId?: string; robotId?: string;
  state: SessionState; reason?: string; createdAt: number; readyAt?: number;
};
export type CreateSessionReq =
  | { backend: "real"; stationId: string }
  | { backend: "sim"; sceneId: string; robotId: string };
```

`lib/contract/codes.ts`：

```ts
export const ERROR_CODES = [
  "TOKEN_EXPIRED", "FORBIDDEN", "LEASE_CONFLICT", "STATION_OFFLINE", "ROBOT_OFFLINE",
  "BRIDGE_DOWN", "FSM_TRANSITION_DENIED", "SAFETY_BLOCKED", "ESTOP_LATCHED",
  "NOT_CONTROL_HOLDER", "CONTRACT_VERSION_MISMATCH", "MEDIA_UNAVAILABLE", "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export const ERROR_TEXT: Record<ErrorCode, string> = { /* 每个码对应一句中文提示 */ } as Record<ErrorCode, string>;
```

**验收**：`tsc` 通过；文档中的 JSON 示例字段与 `types.ts` 完全一致。

---

## 阶段 1 · 输入层（预计 0.5 天）

### 1-1 `lib/input/mapping.ts`：统一按键表（练手 / 云仿真 / 真机共用）

| 动作 | Xbox（standard mapping） | 键盘 |
|---|---|---|
| deadman（按住） | LB `buttons[4]` | 空格 |
| vx 前后 | 左摇杆 Y `-axes[1]` | W / S |
| vy 横移（左为正） | 左摇杆 X `-axes[0]` | Q / E |
| wz 转向（左为正） | 右摇杆 X `-axes[2]` | A / D |
| 速度档 + / − | D-pad ↑ `12` / ↓ `13`（边沿触发） | 1 / 2 / 3 直接选档 |
| FSM 阻尼 / 站立 / 行走 | B `1` / A `0` / X `2`（边沿触发） | Z / X / C |
| 急停 | Y `3` 长按 1 s | Esc（立即） |
| 释放控制权 | Menu `9` | — |

```ts
export type Action = "deadman" | "speedUp" | "speedDown" | "fsmDamp" | "fsmStand" | "fsmWalk" | "estop" | "release";
export const PAD = { deadman: 4, fsmStand: 0, fsmDamp: 1, fsmWalk: 2, estop: 3, speedUp: 12, speedDown: 13, release: 9 } as const;
export const AXES = { vy: 0, vx: 1, wz: 2 } as const;          // 符号在 intent.ts 中处理
export const KEYS = { deadman: " ", fwd: "w", back: "s", left: "q", right: "e", turnL: "a", turnR: "d",
  fsmDamp: "z", fsmStand: "x", fsmWalk: "c", estop: "escape" } as const;
export const ESTOP_HOLD_MS = 1000;
```
同时把 [dev/gamepad/page.tsx](../app/(platform)/dev/gamepad/page.tsx#L5-L16) 里的 `MAPPING` 改成**由这张表生成**，不要再手写一份。

### 1-2 `lib/input/sampler.ts`：单例采样器
- 用一个 `requestAnimationFrame` 循环读取 `navigator.getGamepads()`，并监听 keydown / keyup（焦点在 INPUT / TEXTAREA / SELECT 时忽略）。
- 对外提供 `subscribe(fn)` / `getSnapshot()`（给 `useSyncExternalStore` 用），以及 `start()` / `stop()`（引用计数）。
- 页面隐藏时（`visibilitychange`）或 `blur` 时：清空按键集合，标记 `focusLost=true`。
- 快照结构：`{ pad: { connected, id, axes, buttons } | null, keys: Set<string>, focusLost: boolean, t: number }`。

### 1-3 `lib/input/intent.ts`

```ts
export type TeleopIntent = {
  deadman: boolean;
  loco: { vx: number; vy: number; wz: number };   // 已乘限幅，单位 m/s、rad/s
  speedLevel: 0 | 1 | 2;
  events: ("fsmDamp" | "fsmStand" | "fsmWalk" | "estop" | "release")[];  // 本帧边沿事件
  source: "gamepad" | "keyboard" | "none";
};
export function createIntentReader(opts: { limits: LocoLimits; deadzone?: number; expo?: number }): {
  read(snapshot: InputSnapshot): TeleopIntent;   // 有状态：处理边沿、速度档、Y 长按计时
  setLimits(l: LocoLimits): void;
};
```
规则：
- 死区默认 0.12，去掉死区后重新归一化到 0–1；曲线 `sign(x)·|x|^1.6`。
- 速度档系数为 `[0.3, 0.6, 1.0]`，最终速度 = 曲线值 × 速度档系数 × 限幅。
- **deadman=false 时 loco 全部为 0**；`focusLost` 时 deadman 强制为 false。
- 手柄和键盘同时有输入时，手柄优先。

### 1-4 替换旧用法
- [StatusBar.tsx](../components/shell/StatusBar.tsx) 和 dev/gamepad 页改用 `useInput()`。
- 删除 `components/teleop/useGamepad.ts`。

**验收**
- `grep -rn "getGamepads" components lib app` 只在 `lib/input/sampler.ts` 中出现。
- dev/gamepad 页实时显示 TeleopIntent（vx/vy/wz、档位、deadman、事件），松开 LB 后速度立即归零。

---

## 阶段 2 · teleop 核心：store / 循环 / 传输接口（预计 0.5 天）

### 2-1 `lib/teleop/transport/types.ts`

```ts
export interface Transport {
  readonly backend: Backend;
  connect(): Promise<HelloAckMsg["payload"]>;
  sendCmd(c: CmdMsg["payload"]): void;          // 由 loop 以 50Hz 调用
  requestFsm(target: LocoFsm): Promise<FsmAckMsg["payload"]>;
  requestControl(): void;
  releaseControl(): void;
  estop(source: EstopMsg["payload"]["source"]): Promise<EstopAckMsg["payload"]>;
  resetEstop(): Promise<EstopResetAckMsg["payload"]>;
  onMessage(fn: (m: ServerMsg) => void): () => void;
  close(): void;
}
```

### 2-2 `lib/teleop/store.ts`（单一 store，外部订阅）

```ts
export type TeleopStore = {
  route: "practice" | "sim" | "real" | null;
  session: { id: string | null; state: SessionState | "idle"; reason?: string; since: number };
  hello: HelloAckMsg["payload"] | null;
  control: { you: boolean; holder: string | null };
  intent: TeleopIntent | null;                    // 最近一次发送的意图（展示用）
  state: TeleopStatePayload | null;               // 最近一次状态
  links: { browser_a: { rttMs: number | null; health: LinkHealth }; a_b: LinkHealth; b_c: LinkHealth };
  cmd: { hz: number; lastSeq: number; lastAckSeq: number; latencyMs: number | null };
  estop: { state: EstopState; hops?: EstopAckMsg["payload"]["hops"]; at?: number };
  events: { t: number; level: "info" | "warn" | "error"; source: "browser" | "A" | "B" | "C"; text: string }[]; // 最多 500 条
  intercepts: SafetyMsg["payload"][];             // 最近 5 条，供 HUD toast
};
export const teleop = { get, set(partial), subscribe, reset, log(level, source, text) };
export function useTeleop<T>(selector: (s: TeleopStore) => T): T;  // useSyncExternalStore + selector
```
- 收到 `teleop.state` 时，用 `lastCmdSeq` 对应的发送时间计算 `cmd.latencyMs`（保存最近 64 个 seq→ts）。
- `ping` 每秒一次，收到 `pong` 后更新 `links.browser_a.rttMs`；RTT > 150ms 记为 degraded，3 s 收不到 pong 记为 down。

### 2-3 `lib/teleop/loop.ts`

```ts
export function startCmdLoop(t: Transport, reader: IntentReader): () => void;
```
- 用 `setInterval(20ms)` 发送（50Hz）。页面隐藏后浏览器会节流定时器，所以 `visibilitychange → hidden` 时：**立即补发 3 帧零速 + deadman=false，然后暂停发送**；页面恢复可见后，必须等用户重新按下 deadman 才继续发送非零速度。
- 每帧把 `intent.events` 分发出去：`fsm*` → `t.requestFsm`；`estop` → `estop.trigger("gamepad"|"keyboard")`；`release` → `t.releaseControl()`。
- `store.session.state !== "active" && !== "ready"`，或者 `estop.state !== "normal"` 时，只发零速。
- 统计实际发送频率，写入 `store.cmd.hz`。

### 2-4 `lib/teleop/estop.ts`

```ts
export async function trigger(source): Promise<void>;
// 1) 立即 store.estop.state = "sending"，loop 开始只发零速
// 2) 有 transport 时 await t.estop(source)；超时 300ms 则改走 REST：POST /v1/sessions/{id}/estop
// 3) 收到 ack 后 state = "latched" 并记录 hops；没有会话时直接本地 latched
export async function reset(): Promise<boolean>;
// state = "resetting"，await t.resetEstop()，只有 ok=true 才回到 "normal"，同时 session 回到 ready
```

**验收**：写一个最小的单元自测脚本 `scripts/selftest-intent.mjs`（可选），或在 dev/gamepad 页显示 loop 的实际 Hz（应在 49–51 之间）。

---

## 阶段 3 · 渲染拆分 + 练手改为行走（预计 1.5 天，P0）

### 3-1 `lib/sim/engine.ts` 增加方法

```ts
get qpos(): Float64Array          // 直接返回 data.qpos 视图
get qvel(): Float64Array
setQpos(index: number, values: ArrayLike<number>): void
zeroQvel(from: number, count: number): void
forward(): void                   // mj_forward
ctrl(i: number, v: number): void
qpos0(): number[]                 // model.qpos0，用于读取初始站高
actuatorNames(): string[]
jointQposAdr(name: string): number
```

### 3-2 `lib/render/MjcfRenderer.ts`
把 [SimStage.tsx](../components/sim/SimStage.tsx#L75-L164) 中的场景、灯光、几何体构建，以及 [L349-L364](../components/sim/SimStage.tsx#L349-L364) 的位姿同步、`buildMeshGeometry`、相机跟随（L366-L397）整体移到这里：

```ts
export class MjcfRenderer {
  constructor(engine: SimEngine, opts?: { background?: number });
  attach(canvas: HTMLCanvasElement, view: "scene" | "ego"): void;  // 可挂 1–2 个 canvas
  resize(): void;
  syncFromEngine(): void;         // updateScene + 同步 geom 位姿
  render(): void;
  dispose(): void;
}
```
- `SimStage` 只保留资产预览（assets 页在用），内部改用 `MjcfRenderer`，**删除全部输入代码**（L270-L344）。

### 3-3 `lib/sim/practice.ts`：练手控制器（不跑策略）

```ts
export class PracticeController {
  constructor(engine: SimEngine, limits: LocoLimits);
  fsm: LocoFsm;                                    // 初始 "damp"
  requestFsm(t: LocoFsm): { ok: boolean; code?: string };
  step(dt: number, cmd: CmdMsg["payload"] | null, estopped: boolean): TeleopStatePayload;
}
```
实现要点：
- **FSM 规则**（与真机一致）：`damp → stand`，`stand → walk | damp | sit`，`walk → stand | damp`，`sit → stand | damp`；其他切换返回 `FSM_TRANSITION_DENIED`。急停时强制进入 `damp`。
- **底盘**：只在 `walk` 状态下积分速度。先对指令做加速度限幅（`ax`、`awz`），再更新位姿：`yaw += wz·dt`；`x += (vx·cos yaw − vy·sin yaw)·dt`；`y += (vx·sin yaw + vy·cos yaw)·dt`。把结果写入 free joint（`floating_base_joint`，qpos[0..6]：x, y, z, qw, qx, qy, qz），然后 `zeroQvel(0, 6)`。
- **站高**：`stand / walk` 使用 `qpos0` 中的 z；`damp / sit` 在 1 s 内平滑下降到 z − 0.25（只是视觉上的「蹲下」）。
- **腿部**：所有 position 执行器的目标设为 0（站姿）。`walk` 且速度不为 0 时，hip_pitch / knee 叠加正弦摆动（频率 1.8 Hz，幅度 ∝ 速度），左右腿相位差 π。
- 每帧顺序：写底盘 qpos → 设置 ctrl → `mj_step`（腿部 PD 起作用）→ 再次覆盖底盘 qpos，防止漂移。
- 返回的 `TeleopStatePayload`：`cmdVel` 是原始指令，`appliedVel` 是加速度限幅后的值，`measVel` 等于 `appliedVel`；`safety.clamped` 标记被限幅的维度；`attitude` 取 0；`links` 留空。
- 限幅默认值：`{ vx: 0.6, vy: 0.3, wz: 0.8, ax: 1.0, awz: 2.0 }`，写在 `lib/sim/practice.ts` 顶部常量里，并注明「待与真机 limits 对齐」。
- 可选：「模拟延迟」，用环形缓冲把 cmd 延迟 0 / 100 / 200 ms 再应用。

### 3-4 `lib/teleop/transport/local.ts`
- 实现 `Transport`：`connect()` 返回本地构造的 `hello_ack`（`backend:"wasm"`，相机为两个 `local_render`，limits 来自 practice）。
- 内部 rAF 驱动 `PracticeController.step` 和 `MjcfRenderer`，每 50 ms 生成一个 `teleop.state` 推给订阅者。
- `estop()` 立即返回 `hops:{a:true,b:true}`（本地），并将 `latched` 设为 true。

### 3-5 `components/teleop/PracticeRoute.tsx`
- 复用现有 `SimPrepare` 选资产（**默认选 G1 + G1 场景**）。启动后创建 `LocalTransport` 和 `startCmdLoop`。
- 布局：主画面 ego（跟随相机）+ 画中画 scene，可互换（与 MediaView 使用同一布局组件，见阶段 5）。

**验收**
- 练手模式中：先按 A/X 站立再行走，按住 LB 推摇杆，G1 能前进、横移、转向；松开 LB 后平滑停下。
- 在 damp 状态下推摇杆不动，同时日志提示「需先站立」。
- 按 Esc 或点顶栏急停：G1 立即停止并蹲下，弹窗出现；**长按复位后仍需重新站立 + deadman**。
- 资产页预览仍然正常（SimStage 回归）。

---

## 阶段 4 · mock A + 远程传输 + 会话流程（预计 1.5 天，P0）

### 4-1 `scripts/mock-a.mjs`（`npm i -D ws`，在 package.json 中加 `"mock": "node scripts/mock-a.mjs"`）
监听 8787 端口，实现以下接口：

| 接口 | 行为 |
|---|---|
| `GET /v1/stations` | 返回 2–3 个工位（使用 `Station` 类型） |
| `POST /v1/sessions` | 创建会话；同一工位已被占用时返回 `409 LEASE_CONFLICT` |
| `GET /v1/sessions/{id}/events` (SSE) | 依次推送 `session.state`：queued(可选) → allocating → preflight → ready，每步间隔 0.8–1.5 s |
| `DELETE /v1/sessions/{id}` | ending → ended |
| `POST /v1/sessions/{id}/estop` | REST 急停兜底 |
| `GET /v1/sessions/{id}/media`、`/v1/stations/{id}/panorama` | 返回 `{ whepUrl: null, mock: true }` |
| `WS /v1/sessions/{id}/control` | 处理 hello / cmd / fsm / estop / ping；按 30 Hz 推送 state（运动学积分，和 practice 的规则一致）；被限幅时推送 `safety.intercept` |

故障注入：在启动 mock 的终端里输入命令即可切换（读 stdin）：
`lag 200`（加延迟）· `drop ab`（A–B watchdog 置 down，并自动进入 estopped）· `drop bc` · `intercept`（触发一次姿态拦截）· `deny`（下一次 FSM 请求被拒）· `kill`（断开 WS）· `ok`（恢复正常）。

### 4-2 `lib/api/client.ts` / `sessions.ts` / `stations.ts`
- `apiFetch(path, init)`：拼接 `NEXT_PUBLIC_A_HTTP`，自动带 `Authorization`；非 2xx 时把响应解析成 `{code, message}` 并抛出 `ApiError`。
- `sessions.create(req) / get(id) / end(id) / events(id, onMsg)`（EventSource）/ `estop(id)`。
- `stations.list()`。

### 4-3 `lib/teleop/transport/remote.ts`
- 连接地址 `${A_WS}/v1/sessions/${id}/control?token=...`（mock 阶段 token 可以为空）。
- 连上后发 hello，等 hello_ack；如果版本不在 `serverVersions` 区间内，报 `CONTRACT_VERSION_MISMATCH`。
- `requestFsm / estop / resetEstop` 按 `reqId` 匹配响应，超时 1 s 视为失败。
- 断线后按 0.5 / 1 / 2 / 4 s 退避重连，带上 `resumeSeq`；**重连成功后把 session 设为 ready，需要用户重新按 deadman**。断线期间 LinkBar 中「浏览器–A」段显示 down。

### 4-4 会话流程替换假定时器
- [RealProvisioning.tsx](../components/teleop/RealProvisioning.tsx#L21-L46) 删除 `setInterval`，改为订阅 `sessions.events`，步骤和当前步来自 `session.state`；`failed` 时显示 reason 和「重试 / 返回」按钮。
- [RealRental.tsx](../components/teleop/RealRental.tsx) 的数据源从 `REAL_ROBOTS` 改为 `stations.list()`；409 时显示「占用人 / 预计释放时间」。
- `TeleopWorkspace` 中的 `realPhase` 删除，改为由 `store.session.state` 推导。

**验收**
- `npm run mock` + `npm run dev`：真机流程从选工位 → 准备 → ready 全部由 mock 驱动。
- 在 mock 终端分别输入 `drop bc`、`kill`、`intercept`、`deny`，UI 都有对应表现（见阶段 5 验收）。

---

## 阶段 5 · 遥操 UI（预计 1.5 天，P0）

### 5-1 `RoutePicker.tsx`（替换 TeleopWorkspace 中的 `ModeSwitch`）
三张卡片：练手 / 云仿真 / 真机。每张卡片包含：一句说明、链路简图（例如 `🎮→浏览器→A→B→C`）、前置条件、状态徽标。真机卡片显示工位状态（来自 `stations.list()`）。云仿真卡片在 P1 完成前显示「即将开放」并禁用，用 `FEATURES.remoteSim` 控制。

### 5-2 `RemoteRoute.tsx`（真机 / 云仿真共用）
状态 → 界面：
| session.state | 界面 |
|---|---|
| idle | `RealRental`（选工位） |
| requested / queued / allocating | `RealProvisioning` |
| preflight / ready（未通过预检） | `Preflight` |
| ready / active / estopped | 操作界面（5-3） |
| ending / ended / failed | 结束卡片（时长、急停次数、拦截次数；返回按钮） |

### 5-3 操作界面布局（真机）

```
LinkBar（整行）
┌──────────── MediaView（ego 主画面 + panorama 画中画，可互换）────────────┐ ┌ 侧栏 ─────────┐
│  Hud 叠加层                                                              │ │ LocoPanel     │
└──────────────────────────────────────────────────────────────────────────┘ │ FsmBar        │
EventLog（按来源、级别筛选）                                                   │ Telemetry     │
                                                                             │ SessionPanel  │
                                                                             └───────────────┘
```
- 练手路线使用同样的布局，只是 MediaView 换成两个 three.js canvas；云仿真换成 `StateView`。

### 5-4 各组件内容

| 组件 | 显示内容 | 数据来源 |
|---|---|---|
| `LinkBar` | `🎮 ─ 浏览器 ─RTT─ A ─ B ─RTT─ C`，每段按 ok / degraded / down 着色；B–C RTT 超过 20 ms 变黄；悬停显示检测方、超时和动作（watchdog 表）。练手只显示 `🎮 ─ 浏览器(WASM)` | `store.links`、`state.links`、`state.safety.watchdog` |
| `Hud` | 左上：deadman ●、FSM、速度档；右上：视频延迟 / 控制延迟；底部中间：拦截 toast（3 s 后消失）；estopped 时整个画面加红框和「急停中」 | store |
| `LocoPanel` | vx / vy / wz 三行，每行是一个**三层条**：请求（空心）、放行（实心）、实测（细线），以及数值；被限幅的维度变黄；下方是速度档分段按钮 | `intent`、`state.loco` |
| `FsmBar` | 阻尼 / 站立 / 行走 / 坐下 四个按钮，不在 `allowed` 里的置灰；当前状态高亮；**「站立」需要二次确认**（「已确认机器人周围无人」）；请求中显示 loading，失败时显示 ERROR_TEXT | `state.loco`、`transport.requestFsm` |
| `TelemetryPanel` | 姿态仪（roll / pitch 与 limit，超过 80% 变黄）、电量、最高温度、硬件急停状态、状态频率 | `state` |
| `SessionPanel` | 会话 ID、工位、已用时长、控制权（申请 / 释放 → `control.*`）、结束会话按钮（二次确认） | store |
| `EventLog` | 按 `source` 和 `level` 筛选的真实事件流，最新在上，可暂停滚动 | `store.events` |
| `Preflight` | 6 项检查（手柄已识别、浏览器–A RTT < 150 ms、ego / panorama 视频 live（mock 下自动通过）、FSM ∈ {damp, stand}、急停自测（点一次 → 收到回执 → 复位）、勾选现场安全确认）；全部通过才显示「进入遥操」 | store、transport |

### 5-5 `lib/media/whep.ts` + `MediaView.tsx`
- `playWhep(url, token, video): Promise<() => void>`：创建 `RTCPeerConnection`，添加 recvonly 的 video transceiver，createOffer → POST `application/sdp` → setRemoteDescription(answer)；处理 `Location` 头，关闭时发 DELETE。
- 延迟估计：用 `getStats()` 的 `jitterBufferDelay / jitterBufferEmittedCount` 估算播放延迟，写到 Hud。
- 媒体状态：`idle | connecting | live | error`。error 时显示错误码和「重试」按钮；**视频不可用时不阻塞控制面**（只在 Hud 上显示警告）。
- mock 模式（`whepUrl === null`）下，用 canvas 画测试图（时间戳 + 相机名），通过 `captureStream()` 喂给 video，保证布局和延迟显示能联调。
- 主画面 / 画中画：点画中画即可互换；双击进入全屏。
- 真机租赁页（RealRental）的工位卡片可以展示 panorama 小预览（P1）。

### 5-6 急停 UI 改造（[EstopButton.tsx](../components/shell/EstopButton.tsx)）
- 点击 → `estop.trigger("ui")`；按钮和弹窗状态全部读 `store.estop`。
- 弹窗显示逐跳回执：`A ✓ · B ✓ · C ✓`（每跳显示「等待中 / ✓ / 超时」）。
- 长按 1.5 s 结束后调用 `estop.reset()`，**期间显示「等待服务端确认」**；失败时显示原因，弹窗不关闭。
- 全局 Esc 快捷键在 sampler 中处理，任何页面都生效。

**验收（我会逐条测试）**
1. 真机 mock 全流程：选工位 → 准备 → 预检 → 站立 → 行走 → 结束。
2. LinkBar：`lag 200` 后浏览器–A 段变黄；`drop bc` 后 B–C 段变红，session 进入 estopped，Hud 出现红框。
3. `intercept`：Hud 弹出 toast，EventLog 出现记录，LocoPanel 对应维度变黄。
4. `deny`：FsmBar 显示失败原因。
5. `kill`：自动重连，重连后需要重新按 deadman，期间 loop 只发零速（在 mock 终端日志里看）。
6. 切换浏览器标签页：mock 终端能看到零速帧，之后停止发送。
7. 急停：弹窗显示三跳回执；mock 拒绝复位时弹窗不关闭。

---

## 阶段 6 · 清理与收敛（预计 0.5 天）

| 文件 | 操作 |
|---|---|
| `lib/features.ts` | 增加 `remoteSim: false`（P1 完成后打开）、`dataPages: false` |
| [modules.ts](../lib/modules.ts) | 「数采」「评测」两个占位模块受 `dataPages` 控制，暂时隐藏；「设备」改名为「工位」 |
| `app/(platform)/m/devices/page.tsx` | 改成工位卡片（数据来自 `stations.list()`）：状态、占用人、机器人在线 / 电量 / FSM、「去遥操」链接（`/m/teleop?route=real&station=xxx`） |
| [StatusBar.tsx](../components/shell/StatusBar.tsx) | 显示真实的指令 Hz、控制延迟、视频延迟，以及手柄状态；删除「GPU 池」；右侧显示 `web 0.2.0 · contract v2` |
| [TopBar.tsx](../components/shell/TopBar.tsx) | 「演示环境 / local / 演示数据」改为读环境变量 `NEXT_PUBLIC_ENV_NAME`（dev / staging / field），mock 模式额外显示「MOCK」标签 |
| [session.ts](../lib/session.ts#L25) | 角色从 cookie 读取（登录页增加角色选择，仅演示用）；`viewer` 角色下 FsmBar / LocoPanel / 申请控制权全部禁用 |
| `lib/mock.ts` | 删除已经没用的 `TELEOP_EVENTS`、`TELEOP_SESSION`、`DEVICES`；保留 runs / images（任务页还在用） |
| 删除 | `ControlPanel.tsx`、`CameraPanel.tsx`、`Robot.tsx`、`useGamepad.ts`、`components/teleop/layout.ts`（确认没有引用后删除），以及 globals.css 中对应的无用样式 |
| `package.json` | 版本号改为 0.2.0 |

**验收**：`grep -rn "TELEOP_SESSION\|REAL_CAMERAS\|useGamepad\|CameraPanel" app components lib` 结果为空。

---

## 阶段 7 · 云仿真（P1，有时间再做）

1. `StateView.tsx`：按 `hello_ack.assetRef` 加载同一份 MJCF（mock 阶段直接用内置 G1），**只调用 `engine.setQpos` + `forward()`，不调用 step**，然后交给 `MjcfRenderer` 渲染；角标显示 `backend=sim · 状态延迟`。
2. mock 的 state 增加 `qpos`（底盘 7 维 + 关节摆动）。
3. 打开 `FEATURES.remoteSim`，RoutePicker 的云仿真卡片可用，复用 `RemoteRoute`（创建会话时 `backend:"sim"`，不需要选工位，改为选场景 + 机器人）。
4. 验收：云仿真和真机的操作界面除了主画面之外完全一致。

---

## 8. 时间安排建议

| 日期 | 阶段 |
|---|---|
| 11/27（今天） | 阶段 0 + 阶段 1 |
| 11/28 | 阶段 2 + 阶段 3 前半（engine / renderer 拆分） |
| 11/29 | 阶段 3 后半（练手行走 + 急停）→ **第 1 条路可演示** |
| 11/30 – 12/1 | 阶段 4（mock + remote + 会话流程） |
| 12/2 | 阶段 5 |
| 12/3 | 阶段 6 + 对接 A 的真实端点（黄浩）+ 联调 |
| 12/4 | 里程碑演示；如有剩余时间做阶段 7 |

> [!IMPORTANT]
> 12/2 之前请向黄浩确认：A 的 WS 端点路径、令牌获取方式、WHEP 地址格式。向唐尧林确认：FSM 状态名、limits、watchdog 超时。确认结果写进契约 v0.2，**以契约为准修改 `types.ts` 和 mock**。

---

## 9. 你提交后我会做的检查

1. **构建**：`npx tsc --noEmit`、`npm run build`，并检查没有新增警告。
2. **结构**：对照 §0.2 的目录逐项核对；`TeleopWorkspace.tsx` 少于 150 行；第 6 阶段的 grep 结果为空。
3. **契约一致性**：`docs/backend-contract.md` 的 JSON 示例和 `lib/contract/types.ts` 逐字段对比；mock 的消息类型都能对应到 types。
4. **安全逻辑代码审查**（重点）：
   - deadman=false、失焦、隐藏、断线、急停时只发零速；
   - 急停复位必须等服务端 ack；
   - 重连后需要重新使能；
   - 只有 `sampler.ts` 调用 `getGamepads`。
5. **运行测试**：启动 mock 和 dev server，按阶段 3、4、5 的验收条目逐条测试（包括故障注入），并截图记录结果。
6. **输出**：给你一份检查报告，问题分为「必须修 / 建议修」，附文件和行号链接。

完成一个或几个阶段后，告诉我对应的提交号或分支名即可。
