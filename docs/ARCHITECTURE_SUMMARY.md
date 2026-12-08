# TeleHub 前后端现状与架构总结

> 文档日期：2026-12-07  
> 用途：梳理当前 `/home/zzx/TeleHub` 前端、A 端后端、看门狗及外部契约的完整实现状态，供架构评审与优化讨论使用。

---

## 1. 系统整体拓扑

TeleHub 采用 **浏览器（Frontend） ↔ 平台服务端（Platform A） ↔ 边缘执行端（Edge B，4090 PC） ↔ 真机（Robot C，Unitree G1 Orin）** 的分层架构，当前并行承载三条遥操路线与一条独立看门狗链路：

```mermaid
flowchart LR
  subgraph Browser["浏览器 (Next.js 16 + React 19)"]
    UI["平台壳 / 路由 (/m/teleop, /m/devices, /m/assets...)"]
    WASM["路线 1: MuJoCo WASM Worker + Three.js"]
    RemoteUI["路线 2/3: 手柄/键盘输入 + 视频渲染 + 急停状态机"]
  end

  subgraph A["Platform Server A (10.151.43.x)"]
    NextAPI["Next.js (:3000)\n/api/login, /api/logout, /api/watchdog-b"]
    FastAPI["FastAPI (:8000)\nREST + WS 代理 + 租约/工位管理 + L515 全景"]
    WD_A["a_heartbeat_sender.py\n独立心跳守护进程"]
  end

  subgraph B["Edge Server B (10.151.46.187, 4090 PC)"]
    ExecB["边缘执行网关 (:8765)\n/control + /video (v1.5 协议)\nheadless MuJoCo / 真机桥接"]
    WasmB["WASM 推理网关 (:8766)\n/api/simulation-options + /wasm-control\n50Hz 锁步 SONIC 策略"]
    SupB["B 端看门狗/守护 (:5561)\n/health, /heartbeat, /service/restart"]
  end

  subgraph C["真机 Robot C (192.168.123.164)"]
    Orin["Unitree G1 + Dex3-1"]
  end

  WASM -- "GET /api/simulation-options\nWS /ws/wasm-control" --> FastAPI
  RemoteUI -- "REST /api/lease, /v1/stations/*\nWS /ws/control, /ws/video, /ws/stations/*/panorama" --> FastAPI
  UI -- "GET /api/watchdog-b" --> NextAPI

  FastAPI -- "透传 /control, /video" --> ExecB
  FastAPI -- "透传 /api/simulation-options, /wasm-control" --> WasmB
  FastAPI -- "POST /service/restart" --> SupB
  NextAPI -- "GET /health" --> SupB
  WD_A -- "POST /heartbeat (1s 周期)" --> SupB

  ExecB -- "仅真机路线" --> Orin
```

---

## 2. 技术栈与运行形态

| 层级 | 技术栈 | 默认端口 / 位置 | 说明 |
| :--- | :--- | :--- | :--- |
| **前端应用** | Next.js `16.4.6` (App Router) + React `19.3.1` + TypeScript `5.7` | `:3000` | 零 UI 组件库，纯原生 CSS (`app/globals.css`) |
| **3D / 物理** | `three ^0.187.0` + `@mujoco/mujoco ^4.0.1` + `fflate ^0.8.3` | 浏览器 Web Worker | 无 `@react-three/fiber` / `drei` / `lucide` 依赖 |
| **平台后端 A** | Python FastAPI + `uvicorn` + `websockets` + `pydantic-settings` | `:8000` (`backend/`) | 可通过 `SERVE_STATIC_DIR` 挂载静态资源；开发期跨域调用 |
| **全景采集** | Linux V4L2 + `ffmpeg` (Intel RealSense L515 USB RGB) | A 端本机 (`backend/app/panorama.py`) | 按需拉起单实例采集，多端共享 MJPEG 帧 |
| **看门狗发送端** | 独立 Python 脚本 (`watchdog/a_heartbeat_sender.py`) | A 端后台进程 | 1 Hz 向 B `:5561/heartbeat` 发心跳，支持 jitter/超时保护 |

---

## 3. 前端实现总览

### 3.1 页面与路由 (`app/`)

| 路径 | 状态 | 功能摘要 |
| :--- | :--- | :--- |
| `/login` | 已实现 | 简易角色登录（`operator` / `viewer`，Cookie 会话，`app/api/login`, `/api/logout`） |
| `/m/teleop` | **核心已实现** | 三路线遥操工作台：`RoutePicker` → `PracticeRoute`（路线 1）/ `RemoteRoute`（路线 2 云仿真 & 路线 3 真机） |
| `/m/devices` | **核心已实现** | 工位监控与调度台：B 端就绪探测、工位占用/释放（30min 空闲自动回收）、Sim-First 状态、一键重启 B 端服务、L515 工位全景流、B 端看门狗健康状态 |
| `/m/assets` | **已实现** | 资产广场：卡片网格展示内置/自定义 MJCF 场景与机器人资产、ZIP/XML 上传解析入 IndexedDB (`lib/sim/store.ts`)、3D 缩略预览 |
| `/dev/gamepad` | **已实现** | 手柄实时映射调试台（显示轴/按键、死区、RT 死人开关与意图输出） |
| `/m/tasks`, `/m/collect`, `/m/eval`, `/m/settings` | 占位 / Mock | 平台模块化占位页（`ModulePlaceholder` / `TaskTable` 等原型组件） |

### 3.2 三条遥操路线 (`components/teleop/`)

1. **路线 1：本地练手 (`PracticeRoute.tsx` → `components/sim/WasmSimulator.tsx`)**
   - **刚升级为真实 MuJoCo WASM 物理仿真**（来自 `tongrobot_wasm_integration_20261203` 集成包）。
   - 支持 **4 种预打包模型**（`public/g1-scene/`：`g1-full` 43 轴、`g1-body` 29 轴、`go2` 12 轴、`h1` 19 轴），使用 MEMFS 快速加载。
   - 支持**自定义 `.xml` / `.zip` / `.mjz` 场景文件导入**、虚拟保护绳（挂绳/放绳）、本地 PD 站立。
   - 支持连接 **B 端 SONIC 推理网关**（经 A 端 `GET /api/simulation-options` + `WS /ws/wasm-control` 50 Hz 锁步），解锁键盘全身行走（`W/S/A/D` + 方向键）与 7 自由度单臂偏置调节（`J/L`、`1~7`、`Q/E`、`0`）。
2. **路线 2：云仿真 (`RemoteRoute.tsx`, `backend="sim"`)**
   - 申请 A 端租约 (`POST /api/lease`)，经 A 端代理连接 B 端 `:8765/control` 与 `:8765/video`（支持双路画面 `camera_4` 第一视角 + `camera_third` 第三视角画中画互换，纯二进制 JPEG 帧渲染）。
   - 支持 Xbox 手柄（**RT 死人开关** + 左摇杆平移 + 右摇杆转向 + 十字键/方向键控臂 + 预设动作 clip）与键盘映射。
   - **Sim-First 准入机制**：云仿真会话成功建立并正常操作后，标记该工位当前持有者 `simVerified = true`，解锁路线 3 真机测试。
   - 急停（`LB+RB` / `Esc` / 页面红钮）与**长按 1.5s 复位**：触发后支持自动重连恢复（仿真模式可复位后继续操作）。
3. **路线 3：真机遥操 (`RemoteRoute.tsx`, `backend="real"`)**
   - 复用与路线 2 相同的 `RemoteTransport`、手柄状态机与 HUD，但增加了：
     - **Sim-First 强校验**（未通过云仿真验证时后端返回 `403 SIM_FIRST_REQUIRED`）；
     - 租借/预检流程 (`RealRental.tsx`, `RealProvisioning.tsx`, `Preflight.tsx`)；
     - A 端自动注入 `REAL_ORIN_HOST` (`192.168.123.164`) 到 `connect` 报文；
     - 工位全景监控 (`StationPanorama.tsx`) 叠加显示（WebRTC WHEP 优先，未配置时降级为 A 端 `/ws/stations/{id}/panorama` L515 JPEG 流）。

### 3.3 核心前端库 (`lib/`)

| 目录 | 核心模块 | 职责 |
| :--- | :--- | :--- |
| `lib/api/` | `client.ts`, `lease.ts`, `stations.ts`, `sessions.ts`, `browserId.ts` | A 端 HTTP/WS 基址解析（支持 `:8000` 跨域或 `NEXT_PUBLIC_A_SAME_ORIGIN=1`）、浏览器持久 `client_id`、租约与工位 API 封装 |
| `lib/contract/` | `edgeProtocol.ts`, `codes.ts`, `types.ts` | A↔B v1.5 协议类型定义与中文错误码映射 |
| `lib/input/` | `mapping.ts`, `intent.ts`, `sampler.ts`, `useInput.ts` | Gamepad + 键盘统一采样、死区滤波、RT 死人开关（松开立即归零）、SONIC 速度限幅与手臂指令生成 |
| `lib/teleop/` | `store.ts`, `loop.ts`, `estop.ts`, `transport/remote.ts`, `transport/local.ts` | 20 Hz 指令发送循环、1 Hz 心跳与 RTT 统计、急停/长按 1.5s 复位逻辑、远程/本地传输抽象 |
| `lib/media/` | `jpegWs.ts`, `whep.ts` | 二进制 WebSocket JPEG 解码 (`createImageBitmap` → Canvas) 与 MediaMTX WebRTC WHEP 客户端 |
| `lib/wasm-sim/` | `protocol.ts`, `scene-source.ts`, `g1.worker.ts` | **新版**真实物理 MuJoCo WASM Worker（MEMFS + fflate + 50Hz 锁步 SONIC 客户端） |
| `lib/sim/` | `engine.ts`, `assetCache.ts`, `mujoco.worker.ts`, `store.ts`, `compose.ts`, `g1.ts`, `practice.ts` | **旧版**运动学练手引擎 + `.mjb` 预编译 + Cache API 缓存 + IndexedDB 资产仓库（目前 `/m/assets` 仍依赖 `store.ts`/`engine.ts`，`loadMujocoRuntime()` 被新 Worker 复用） |

---

## 4. 后端实现总览 (`backend/app/` + `app/api/` + `watchdog/`)

### 4.1 FastAPI REST 接口 (`backend/app/routers/api.py`)

| 方法与路径 | 功能 |
| :--- | :--- |
| `GET /health` | 健康检查，返回 `edge_b` 地址 |
| `GET /api/lease` | 查询当前活跃控制租约及全景 WHEP URL |
| `POST /api/lease` | 申请单机互斥控制租约（校验工位归属与 `real` 路线的 Sim-First 准入），返回 `session_id` 及 `/ws/control`、`/ws/video` URL |
| `DELETE /api/lease/{session_id}` | 主动释放租约 |
| `GET /v1/stations` | 获取工位列表（默认单工位 `station-g1-01`），聚合 B 端就绪探测 (`edge_probe`)、工位分配 (`station_manager`) 与全景配置 |
| `POST /v1/stations/{id}/probe` | 强制实时探测 B 端就绪状态 |
| `POST /v1/stations/{id}/allocate` | 占用工位（要求 B 端就绪且未被他人占用，30 分钟无活动自动释放） |
| `POST /v1/stations/{id}/release` | 释放工位（同时清理对应活跃租约） |
| `POST /v1/stations/{id}/sim-verified` | 标记该工位持有者已通过云仿真 Sim-First 验证 |
| `POST /v1/stations/{id}/restart` | 转发重启指令至 B 端守护服务 (`:5561/service/restart`，支持 `sim_stack` / `edge_executor` / `sim_all`；活跃真机会话时拒绝 `409`) |
| `GET /api/simulation-options` | 透明代理至 B 端 WASM 网关 (`:8766/api/simulation-options`)，不可达时优雅降级返回 `available: false` |

### 4.2 FastAPI WebSocket 通道 (`backend/app/routers/ws.py` & `edge_proxy.py`)

| 路径 | 查询参数 | 行为与安全控制 |
| :--- | :--- | :--- |
| `WS /ws/control` | `session_id` | 校验租约有效性（无效以 `4003` 关闭）；双向透传 A↔B `:8765/control` JSON；为 `real` 自动注入 `REAL_ORIN_HOST`；统计 `a_b_rtt_ms`；浏览器断开时兜底向 B 发 `stop` 并自动释放租约 |
| `WS /ws/video` | `session_id`, `cam` | 校验租约；零拷贝二进制透传 B `:8765/video`（支持 `camera_4` / `camera_third`） |
| `WS /ws/stations/{id}/panorama` | — | 推送 A 端本机 Intel RealSense L515 彩色相机 10fps MJPEG 帧（多订阅者共享单个 `ffmpeg` 进程，无订阅者自动停采） |
| `WS /ws/wasm-control` | `controller`, `model`, `source` | 活跃 `real` 租约存在时以 `4009` 拒绝；双向透传至 B `:8766/wasm-control` 50 Hz 锁步控制；上游不可达时下发中文 `error` 帧 |

### 4.3 后端核心模块 (`backend/app/`)

- `config.py`：基于 `pydantic-settings` 读取 `.env`（`EDGE_B_HOST`、`EDGE_B_PORT=8765`、`EDGE_B_WASM_PORT=8766`、`B_SUPERVISOR_PORT=5561`、`REAL_ORIN_HOST`、`MEDIAMTX_PANORAMIC_WHEP_URL`、`L515_COLOR_DEVICE`）。
- `lease_manager.py`：全局单租约互斥锁（内存态）。
- `station_manager.py`：工位状态机（内存态：分配归属、30min 空闲回收、Sim-First 标记、就绪缓存）。
- `edge_probe.py`：通过短连 B 端 `:8765/control` 发送探测握手获取 `b_online`、`sim_stack_ready`、`ready`、`latched`、`harness_enabled`、`available_clips` 等状态。
- `station_logger.py`：结构化审计日志，写入 `/tmp/telehub_logs/station.log`（避免触发工作区热重载）。
- `panorama.py`：自动发现 USB VID/PID `8086:0b64` (L515 RGB) 并通过 `ffmpeg` 分发带时间戳的二进制 JPEG 帧。

### 4.4 Next.js 侧 API 与独立看门狗

- `app/api/watchdog-b/route.ts`：Next.js 服务端 Route Handler，直连 B 端 `:5561/health`（1s 超时），向 `/m/devices` 返回看门狗健康/急停/心跳延迟状态。
- `watchdog/a_heartbeat_sender.py`：独立于 FastAPI 的 Python 守护进程，以 1s 间隔向 B 端 `:5561/heartbeat` POST 心跳，断链时触发 B 端硬件/软件急停保护。

---

## 5. 现行协议与契约文档 (`docs/`)

| 文档 | 内容 |
| :--- | :--- |
| [A_B_PROTOCOL_v1.5.md](file:///home/zzx/TeleHub/docs/A_B_PROTOCOL_v1.5.md) | 路线 2/3（云仿真 & 真机）A↔B 主控与视频流协议（含就绪探测、clip 动作、双相机、急停/复位） |
| [A_B_WASM_CONTRACT.md](file:///home/zzx/TeleHub/docs/A_B_WASM_CONTRACT.md) | 路线 1 浏览器 WASM ↔ A 代理 ↔ B `:8766` SONIC 50 Hz 锁步控制契约 |
| [B_SUPERVISOR_CONTRACT.md](file:///home/zzx/TeleHub/docs/B_SUPERVISOR_CONTRACT.md) | A→B `:5561` 服务重启与看门狗守护接口契约 |
| [GAMEPAD_GUIDE.md](file:///home/zzx/TeleHub/docs/GAMEPAD_GUIDE.md) | 手柄键位映射与 RT 死人开关安全规范 |

---

## 6. 当前架构已知待优化点（供评审参考）

1. **两套 WASM 引擎与资产体系并存（历史包袱）**
   - 旧版 `lib/sim/`（运动学近似 + `public/sim-assets/` + `.mjb` 预编译 + `LocalTransport` + `SimPrepare`）仍留在仓库中，目前仅被 `/m/assets` 资产广场和 `loadMujocoRuntime()` 复用；
   - 新版 `lib/wasm-sim/`（真实物理 + `public/g1-scene/*.zip` + `WasmSimulator.tsx`）已接管路线 1，但尚未与 `/m/assets` 的 IndexedDB 资产库打通（目前只能通过本地文件选择框导入 XML/ZIP）。
2. **路线 1（浏览器 WASM + B 端 SONIC）与路线 2（B 端 headless MuJoCo + 视频流）的定位边界**
   - 目前两者并存：路线 1 物理在浏览器跑、B 端只跑策略（`:8766`）；路线 2 物理/渲染/策略全在 B 端跑（`:8765`）并承担 Sim-First 准入；
   - 是否需要统一、互补，或让路线 1 的自定义场景/SONIC 验证也能计入 Sim-First，值得在架构层面明确。
3. **输入控制与手臂控制尚未统一**
   - 路线 2/3 使用 `lib/input/`（Xbox 手柄 + RT 死人开关 + 20 Hz 连续速度 `vx/vy/wz`）；
   - 路线 1 (`WasmSimulator.tsx`) 仅支持键盘离散意图（`forward/turn ∈ {-1,0,1}`）与浏览器侧手臂角度偏置叠加，尚未接入 Xbox 手柄与统一控制栏。
4. **A 端状态全内存化 & 单工位硬编码**
   - `lease_manager`、`station_manager`、`simVerified` 均存在进程内存中，重启 FastAPI 即丢失；且工位目前硬编码为单个 `station-g1-01`，多机/多工位扩展需要抽象工位注册表与配置持久化。
5. **双后端入口边界（Next.js Route Handler vs FastAPI）**
   - `/api/watchdog-b` 和 `/api/login` 在 Next.js `:3000` 侧，其余 API/WS 在 FastAPI `:8000` 侧；若未来上生产反代或统一鉴权（把登录态透传到租约/工位操作），建议收敛网关入口并补齐服务端鉴权校验（当前 `client_id` 仅靠浏览器 `localStorage` 自报）。
