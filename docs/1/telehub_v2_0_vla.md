# TeleHub v2.0 平台升级与 VLA 真机评测总开发文档

> **文档定位**：本文件为 `TeleHub`（Next.js 16 + React 19 + Python FastAPI + Edge B 4090 + Unitree G1/Dex3-1）从 v1.5 遥操原型升级为**多用户云具身开发与 VLA 真机评测平台**的总开发规范，可直接用于团队评审与 AI Coding Agent 分阶段执行。
>
> **核心目标**：
> 1. 独立纯本地 **网页 WASM 沙盒**（脱离 B 端 `:8766` 依赖，支持内置/上传 `.onnx` WBC 策略）。
> 2. 拆分 **云仿真算力池（多用户并发）** 与 **真机工位池（1:1 排他互斥）**，实现状态持久化与统一鉴权。
> 3. 打通 **BYOC/BYOS 二开闭环**（选机器人 → 选基础镜像 → 传 `.pt`/`.safetensors`/`.onnx` 策略与场景 → 云仿真冒烟验签 → 真机评测）。
> 4. 支持 **SONIC 遥操 ↔ VLA 抓取热切换**（沿用 GR00T-WholeBodyControl 混合动作接口：64 维 `motion_token` + 左右 Dex3 各 7 维关节角 + 语言 Prompt）。

---

## 1. 产品信息架构与左侧导航重构

不再将“遥操、数采、真机评测”拆成三个孤立且互相抢锁的一级页面，而是按**“本地零算力 vs 云端资源工作流”**重组为 4 个核心左侧菜单：

| 左侧菜单 | 路由 | 核心定位与功能 |
| :--- | :--- | :--- |
| **1. 本地沙盒 (WASM)** | `/m/sandbox` | **纯浏览器本地运行**（零服务器消耗、不排队）。内置官方轻量 `.onnx` WBC 策略，支持用户上传自定义 `.onnx` 策略与本地场景，用于新手练手与快速体验。 |
| **2. 云端实验室 (Workspace)** | `/m/workspace` | **核心主工作台**。先选择目标机器人型号与任务模式（`遥操` / `数采` / `策略评测`）→ 申请云仿真容器测试与验签 → 验证通过后一键绑定空闲真机工位开测。 |
| **3. 资产与策略库 (Assets)** | `/m/assets` | 统一管理：① 平台标准机器人模型（锁定关节序）；② 平台预置基础镜像列表；③ 用户上传的策略包（含 `verified` 验签状态）；④ 自定义仿真场景包。 |
| **4. 工位调度台 (Stations)** | `/m/stations` | 仅管理物理真机工位（如 `工位 1: G1+Dex3-1`、`工位 2`...），展示占用状态、L515/MediaMTX 全景流、电量与现场运维复位状态。 |

---

## 2. 核心业务闭环：SONIC 遥操 → 无缝切换 VLA 抓取

在云仿真与真机模式下，系统采用**“快慢双频异步分层架构”**：底层 **SONIC WBC（50 Hz+）常驻保平衡**，上层支持在单个会话内将控制源在 **手柄遥操** 与 **用户 VLA 模型** 之间无缝热切换。

```text
[1. 启动会话] ──▶ B 端拉起 SONIC WBC (50Hz 常驻) + 用户 VLA 容器 (预热就绪、待命)
      │
      ▼
[2. SONIC 遥操阶段] ──▶ 用户用 Xbox 手柄 (RT 死人开关) 控制 G1 走到目标操作桌前，松杆停稳
      │
      ▼ (前端输入 Prompt 如 "pick up the cup"，点击「切换 VLA 接管」)
[3. VLA 抓取阶段] ──▶ A→B 发 switch_control(target="vla", prompt="...")
      │                ├── VLA 容器 (5~30Hz 异步): 读取图像 + 关节状态 + Prompt
      │                │   输出: motion_token[64] + left_hand_joints[7] + right_hand_joints[7]
      │                └── Safety Proxy 校验后打包为 token_state 喂给 SONIC → 驱动全身与 Dex3 双手
      │
      ▼ (任务完成 / 异常接管 / 点击「切回遥操」或拍急停)
[4. 安全退出/接管] ──▶ 随时可切回手柄遥操，或触发 stop(站稳退出) / estop(阻尼急停)
```

### VLA → SONIC 混合动作接口规范（对齐 GR00T-WholeBodyControl / 1023 Demo）

| 动作部分 | VLA 输出字段 | 维度与类型 | B 端 SONIC 使用方式 |
| :--- | :--- | :--- | :--- |
| **身体（腿、腰、手臂）** | `motion_token` | `float32[64]` | 中转打包为 `token_state`，SONIC 结合机器人当前状态生成身体关节目标 |
| **左手 Dex3-1 灵巧手** | `left_hand_joints` | `float32[7]` | 经限位/平滑滤波后直接作为左手 7 自由度关节角目标 |
| **右手 Dex3-1 灵巧手** | `right_hand_joints` | `float32[7]` | 经限位/平滑滤波后直接作为右手 7 自由度关节角目标 |

**安全与切换红线**：
1. **切入前置条件**：仅当机器人处于停稳站立态（底盘速度 ≈ 0）时允许从 `teleop` 切换至 `vla`。
2. **异步防摔兜底**：VLA 容器若推理超时（如 > 500 ms）或崩溃退出，底层 SONIC 保持最后有效安全姿态原地站稳，绝不直接断力矩摔机，并向前端推送 `vla_timeout` / `vla_exit` 告警。
3. **最高优先级接管**：VLA 运行期间，用户按住手柄 `RT` 强行推杆或点击网页“切回遥操/急停”，必须立刻剥夺 VLA 控制权。

---

## 3. 网页 WASM 本地沙盒独立化设计

彻底解决当前路线 1 强依赖 B 端 `:8766` 且与真机租约冲突（`4009`）的问题：

1. **断开服务端推理依赖**：`/m/sandbox` 纯在浏览器 **Web Worker** 中运行（`MuJoCo WASM` + `onnxruntime-web`），不连接 FastAPI 与 Edge B，零网络延迟。
2. **WBC 策略选择与上传**：
   * **默认选择**：为预打包机器人（`g1-full` 43 轴、`g1-body` 29 轴、`go2`、`h1`）各内置 1~2 个轻量 `.onnx` WBC 策略，经 Cache API 持久化缓存。
   * **自定义上传**：允许用户上传符合该机器人观测/动作维度的本地 `.onnx` 文件（仅存浏览器 IndexedDB，不上传服务器）。
   * *说明*：`.pt` / `.safetensors` 大模型仅支持在云端 4090 节点运行，不在浏览器端执行。
3. **统一历史代码与输入**：
   * 清理旧版 `lib/sim/` 冗余引擎，将 `/m/assets` 的 IndexedDB 资产库直接打通至新版真实物理引擎 `lib/wasm-sim/`。
   * 将 `lib/input/`（Xbox 手柄 + RT 死人开关）统一接入 `WasmSimulator.tsx`，使本地练手与云端遥操键位 100% 一致。

---

## 4. 二次开发（BYOC / BYOS）与资产管理设计

### 4.1 资产四要素解耦（不让用户上传整套 Docker 镜像）

1. **机器人型号（平台锁定）**：用户新建策略项目时必选目标机型（如 `Unitree G1 + Dex3-1 (43 DoF)`）。选定后，机器人本体 MJCF、关节顺序、控制频率与观测 Schema 全部锁定。
2. **基础镜像（平台预置）**：B 端预置 2~3 个标准基础镜像（如 `tongrobot/base:py310-torch2.4-cu121`、`tongrobot/base:onnx-trt`）。镜像地址公开供用户本地调试，但提交到平台时**只需在网页下拉勾选镜像，不上传镜像文件**。
3. **用户策略包（`.zip` 上传）**：支持 `.pt`、`.safetensors`、`.onnx` 权重 + 轻量 Python 适配代码 + `manifest.yaml`。平台提供标准抽象基类：
   * **模式 A（VLA + 平台 SONIC，MVP 主打）**：继承 `TongRobotVLAPolicy`，实现 `on_init(config)` 和 `step(obs, prompt) -> {motion_token, left_hand_joints, right_hand_joints}`。
   * **模式 B（自定义全身 WBC）**：继承 `TongRobotWBCPolicy`，接管全身控制。
4. **仿真场景包（可选上传）**：默认使用平台标准场景；用户上传自定义环境 `.zip` 时，仅允许包含桌面/道具/障碍物 XML 与 Mesh，B 端启动时强制 `<include>` 平台内置的 G1 机器人本体 MJCF。

### 4.2 强制前置验证（Sim-First Gate）与安全沙盒

* **沙盒隔离**：用户策略容器启动时强制 `--network=none`（断绝外网与真机 Orin ZMQ 网段），仅通过本地 Unix Socket / gRPC 与宿主机上的独立 **Safety Proxy** 通信。
* **自动化冒烟验证**：策略包/场景包上传至 A 端对象存储（计算 `SHA256`）后，须先在 B 端无头跑 N 步冒烟测试，自动校验：依赖导入、输出维度（如 `64 + 7 + 7`）、无 `NaN/Inf`、推理耗时达标、场景无穿模爆炸。
* **永久通行证绑定**：验证通过后，A 端在数据库中将 `(user_id, robot_model, policy_sha256)` 标记为 `verified`。拥有 `verified` 徽章的策略版本可直接预约任意空闲真机工位，无需重复验证。

---

## 5. 多用户并发与双层租约互斥架构

彻底重构当前内存态的单租约锁（`lease_manager.py`），拆分为**两层独立资源池**并持久化至数据库（SQLite / PostgreSQL）：

```text
用户请求 ──▶ [云仿真算力池 (Sim Pool)]        ──▶ 多用户并发，按容器显存配额调度
         └──▶ [真机工位池 (Real Station Pool)] ──▶ 强绑定物理工位 (如 工位1)，严格 1:1 排他互斥
```

### 5.1 资源隔离与配额分级（单台 4090 节点 B）
* **真机优先独占**：物理工位运行时，B 端真机控制网关与 SONIC 进程绑定独占 CPU 核心（`--cpuset-cpus`）与预留显存，严禁被并发仿真容器抢占导致控制抖动。
* **云仿真两档配额**：
  * **轻量档（遥操 / 数采 / ONNX）**：配额 2~4 GB 显存，单机可并发 2~3 个实例。
  * **重型档（VLA `.pt` / `.safetensors`）**：配额 12~16 GB 显存，单卡 4090 同时仅允许 1 个重型 VLA 实例运行（其余排队）。

### 5.2 统一鉴权与数据库核心表（Platform A）
* **收敛鉴权**：将 Next.js `/api/login` 签发的 JWT / Session 透传至 FastAPI，废弃仅靠前端 `localStorage` 自报 `client_id` 的不安全做法。
* **核心数据表**（具体 SQLAlchemy 模型见 `backend/app/models.py`）：
  * `users`：用户账号、角色（`operator` / `developer` / `admin`）。
  * `stations`：多工位注册表（`station_id`, `robot_model`, `edge_b_host`, `orin_host`, `panorama_url`, `ops_status`: `READY` / `IN_USE` / `PENDING_RESET` / `CHARGING`）。
  * `policy_artifacts` & `scene_artifacts`：资产元数据、存储 URL、`sha256`、绑定机型、基础镜像 ID、`verified` 状态及验证报告 JSON。
  * `sim_sessions`：云仿真并发实例记录（`session_id`, `user_id`, `edge_b_host`, `tier`: `light`/`heavy`, `status`）。
  * `station_leases`：真机工位 1:1 互斥租约表（带唯一活跃约束与空闲超时自动回收）。

---

## 6. A ↔ B 协议演进增量设计（v1.5 → v2.0）

向下 100% 兼容现有 `A_B_PROTOCOL_v1.5.md`，在 `/control` 通道新增以下 4 组报文：

### 6.1 `validate` 冒烟验证（A → B）
```json
{
  "type": "validate",
  "job_id": "val_20261207_001",
  "robot_model": "g1_dex3",
  "image_id": "tongrobot/base:py310-torch2.4-cu121",
  "policy_mode": "vla_with_sonic",
  "code_bundle": { "url": "http://10.151.43.x:8000/files/policy_abc.zip", "sha256": "...", "entrypoint": "main:MyVLA" },
  "scene_bundle": null,
  "steps": 50
}
```
* B 端推送进度事件 `asset_downloading` / `validating`，完成后回 `event(validation_report)`（含 `passed`, `avg_step_ms`, `error_stage`, `detail`）。

### 6.2 `connect` 扩展（A → B）
新增 `runtime` 字段（不传则默认纯 SONIC 遥操）：
```json
{
  "type": "connect",
  "session_id": "sess_001",
  "mode": "teleop",
  "backend": "real",
  "host": "192.168.123.164",
  "runtime": {
    "robot_model": "g1_dex3",
    "image_id": "tongrobot/base:py310-torch2.4-cu121",
    "policy_mode": "vla_with_sonic",
    "code_bundle": { "url": "...", "sha256": "...", "entrypoint": "main:MyVLA" },
    "scene_bundle": null
  }
}
```

### 6.3 `switch_control` 会话内热切换（A → B）
用于在同一个活跃会话中，无缝切换 SONIC 手柄遥操与 VLA 自主抓取：
```json
{
  "type": "switch_control",
  "session_id": "sess_001",
  "target": "vla",
  "prompt": "pick up the red cup on the table"
}
```
* `target`：`"teleop"` | `"vla"`。
* B 端响应 `event(control_switched)`（`data: { "active": "vla", "prompt": "..." }`）或 `event(control_switch_rejected)`（如 `reason: "not_standing"` / `"vla_not_loaded"`）。

### 6.4 `log` 实时容器日志流（B → A）
```json
{
  "type": "log",
  "session_id": "sess_001",
  "job_id": null,
  "stream": "stderr",
  "ts": 1796630400.12,
  "line": "[VLA] Loaded safetensors weights in 3.2s, inference avg 42ms"
}
```

---

## 7. 分阶段研发路线图（Agent 执行清单）

| 阶段 | 核心改造范围 | 关键验收标准 |
| :--- | :--- | :--- |
| **Phase 1：导航重构与 WASM 独立** | 重组左侧 4 模块导航；清理旧 `lib/sim/`；本地 WASM 接入 `onnxruntime-web`（内置 + 上传 `.onnx`）并统一 `lib/input/` 手柄控制 | 断网或 B 端关机时，`/m/sandbox` 可独立流畅运行 G1 本地练手，不再请求 `:8766` |
| **Phase 2：双层互斥锁与持久化** | FastAPI 引入 SQLite/PG（`backend/app/models.py`）；拆分 `sim_sessions`（多并发）与 `station_leases`（真机 1:1 排他）；打通 Next.js 与 FastAPI 统一用户鉴权 | 用户 A 占用工位 1 跑真机时，用户 B 无法抢占工位 1，但可正常申请云仿真容器独立测试；重启 FastAPI 状态不丢失 |
| **Phase 3：资产上传与 Sim-First 验签** | A 端实现代码包/场景包上传（SHA256 存储）与 `validate` 状态机；前端实现资产管理页 + `xterm.js` 实时日志终端；B 端实现无外网沙盒与冒烟验证 | 用户可勾选基础镜像上传 VLA `.zip` 包，网页实时看到验证日志并获得 `verified` 徽章 |
| **Phase 4：VLA 热切换与真机评测闭环** | 实现 `switch_control` 协议与前端 Prompt 输入框 + 一键切换按钮；B 端打通 VLA (`64+7+7`) → SONIC 异步桥接与超时兜底 | 真机/云仿真中可先用 Xbox 手柄走至桌前 → 输入 Prompt 切 VLA 执行抓取 → 随时切回手柄或急停 |