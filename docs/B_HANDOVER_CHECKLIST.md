# TeleHub 边缘节点 B（4090 PC）完整适配交付清单

> **背景**：平台服务器 A（FastAPI `:8000` + Next.js 前端 `:3000`）已基本开发完成，并通过 `mock_b_server.py` 完成全链路联调。  
> 平台面向用户提供 **两条并行路线**，三类镜像/容器职责严格解耦：
> - **路线 1（默认开箱体验路线）**：B 端常驻完整镜像 `mvp/b-edge:sonic-v1.2`（39 GB），**仅专用于 SONIC 仿真与真机遥操（不含任何用户 VLA，不往内塞用户代码）**，用户无需上传策略即可直接体验「云仿真遥操验收 → 真机遥操」。
> - **路线 2（开发者自定义策略路线）**：与路线 1 遥操镜像完全隔离——开发态使用基于 `mvp/g1-dev-base:1.0` 派生的 CPU 开发容器镜像；冒烟验签、云仿真与真机挂载运行态使用独立的 `--network=none` 用户策略沙盒镜像（或用户冻结快照 `frozen_image_id`），通过 B 端 Safety Proxy / TongRobot 桥协作执行。
>
> **本交付包内包含的全部配套文件**：
> 1. 协议总契约：`docs/A_B_PROTOCOL.md`（v1.2 ~ v2.1 全量规范，Single Source of Truth）
> 2. 增量协议文档：`docs/A_B_PROTOCOL_v2.0.md`、`docs/A_B_PROTOCOL_v2.1.md`
> 3. 运维看门狗契约：`docs/B_SUPERVISOR_CONTRACT.md`（`:5561` 服务状态与仿真重启）
> 4. 用户策略统一 SDK：`sdk/tongrobot_vla_sdk.py`、`sdk/manifest.example.yaml`
> 5. 可运行协议参考桩：`reference/mock_b_server.py`、`reference/vla_policy_runner.py`
> 6. B 端开发容器单网关与防火墙脚本：`deploy/b-dev-gateway/`（`nginx.conf`、`docker-compose.yml`、`setup-b-firewall.sh`）

---

## 阶段 P0：优先打通「路线 1 · 默认仿真遥操 → 真机遥操」

> **目标**：基于 B 端已有的常驻完整镜像 `mvp/b-edge:sonic-v1.2`，优先让路线 1 真机遥操端到端跑通。此阶段**完全不涉及**用户自定义策略与开发容器。

### P0 适配项清单
- [ ] **P0.1 主控与双视频通道（`:8765`）**
  - `ws://<B_IP>:8765/control`（JSON ≤ 256 KB，单实例互斥，重复连入回 `event(busy)`）
  - `ws://<B_IP>:8765/video?session_id=<SID>&cam=<CAM>`（10 Hz Binary：`[8B float64 BE ts] + [raw JPEG]`；支持 `camera_4` 第一人称 + `camera_third` 仅 sim 第三视角）
- [ ] **P0.2 v1.5 完整遥操与安全状态机**
  - `connect` 支持可选字段 `profile`（`safe`/`full`，**`backend="real"` 强制锁定 `safe`**）与 `upper_body_pose`（`relaxed`/`default`）；`real` 建连自动停本机 sim 栈并回 `event(sim_stack_stopped)`
  - `heartbeat` / `heartbeat_ack`（5 Hz，TRT 预热子进程不阻塞；分阶段超时：`phase="rl"` 3.0 s、使能前 30.0 s）
  - `teleop` 支持 `mode 0..26` 与 `height`（`safe` 档仅允许 `{0,1,2,4}`、`speed ≤ 0.80 m/s`、`height ∈ [0.30, 0.80]`；越权回 `event(teleop_mode_rejected)`）
  - `harness`（仅 `sim` 显式放绳/挂绳 + `event(harness_state)`）、`arm_teleop`（仅 `sim` 右臂增量）、`motion`（挂载 `kit_wave_gentle` / `kit_wave_high`，兼容别名 `"wave"`）
  - 真机使能与急停复位：`ramp_confirm`、`reset_estop`、`stop`（不锁存）、`estop`（锁存），以及 20 Hz `state` 中的 `tele`（`track_err`/`rej`/`age_ms`）与 `phase` 字段
  - `status` 返回 `profile`、`supported_modes`、`available_clips`、`arm_teleop_supported`、`harness_enabled`、`latched`
- [ ] **P0.3 `:5561` 运维看门狗与仿真栈一键重启**
  - 按 `docs/B_SUPERVISOR_CONTRACT.md` 提供 `GET /service/status` 与 `POST /service/restart`（仅限重启本机仿真与 `:8765`，严禁触碰真机）
- [ ] **P0.4 真机无线前提检查**
  - 确认 B 端与 Orin 无线网卡已关闭省电模式（`iw dev <iface> set power_save off`），防止延迟尖峰触发 Bridge 400ms 看门狗。

**P0 验收标准**：在网页 `/m/workspace` 选「云端仿真」放绳行走/挥手通过 → 切换「真机控制」完成 `ramp_confirm` → 手柄 `RT` 死人开关可稳定遥操真机站立/慢走/深蹲/挥手，按 `Esc` 急停立刻切阻尼。

---

## 阶段 P1：打通「路线 2 · 自定义策略包上传（BYOC）+ 冒烟验签 + 挂载运行」

> **目标**：让外部开发者打包上传 `.pt` / `.safetensors` / `.onnx` 策略（及可选仿真场景）后，能在 B 端完成无头冒烟验签并在云仿真 / 真机运行。

### P1 适配项清单
- [ ] **P1.1 基础镜像已与 B 端对齐（仅 2 套）**
  - A 端 `backend/app/catalog.py` 与网页端已同步对齐为 B 端实际 2 套镜像：
    - `mvp/g1-dev-base:1.0`（1.03 GB · 路线 2 开发者唯一基础镜像，用户基于此自行构建代码环境）
    - `mvp/b-edge:sonic-v1.2`（39 GB · 路线 1 常驻遥操专用，系统托管不可被路线 2 选中）
- [ ] **P1.2 实现 `validate` 无头冒烟验签（`/control` 通道）**
  - 收到 `{"type":"validate","job_id":...,"robot_model":...,"image_id":...,"policy_mode":...,"code_bundle":{url,sha256,entrypoint},"scene_bundle":...,"steps":50}`：
    1. 推 `event(asset_downloading)`，从 `code_bundle.url` 下载压缩包（**同时兼容 `.zip` 与 `.tar.gz`/`.tgz`**）并校验 `sha256`；如有 `scene_bundle` 同步下载解包并强制 `<include>` 平台锁定 G1 MJCF；
    2. 推 `event(validating)`，在 **`--network=none`** 离线容器内实例化 `entrypoint`（如 `main:MyPolicy`），调用 `on_init(config)` + `reset()`，在 headless MuJoCo 跑满 `steps` 步；
    3. 实时回推容器日志 `{"type":"log","job_id":...,"stream":"stdout|stderr","ts":...,"line":...}`；
    4. 校验输出维度（模式 A `64+7+7` / 模式 B `29 轴`）、无 `NaN/Inf`、平均单步耗时 ≤ 200 ms、物理无发散；
    5. 推终态 `event(validation_report)`（`data: {passed, steps_completed, avg_step_ms, p95_step_ms, error_stage, detail}`）。
- [ ] **P1.3 实现 `connect.runtime` 策略/场景挂载与 3 种控制模式**
  - `connect` 不含 `runtime` 时，行为 100% 保持 P0 路线 1 纯遥操；
  - `connect` 含 `runtime` 时，在 `--network=none` 容器加载 `runtime.image_id`（基础镜像或冻结镜像 `frozen_image_id`）及 `code_bundle` / `scene_bundle`：
    - **模式 A（`vla_with_sonic`）**：底层 SONIC ≥50 Hz 常驻保平衡；上层 VLA 5~30 Hz 输出 `motion_token[64] + left_hand[7] + right_hand[7]`；若 VLA **> 500 ms 无输出或进程退出**，SONIC 自动保持最后安全姿态站稳并回 `event(vla_timeout)` / `event(vla_exit)`，绝不断力矩摔机；
    - **模式 B（`custom_wbc`）**：容器通过本地 Unix Socket / Safety Proxy 桥接至 TongRobot 5558 `stream_joint_lowcmd`（50 Hz 29 轴），受 `joint_limits` 与倾斜保护硬边界约束；
    - **模式 C（`vla_with_custom_wbc`）**：用户容器内部串联 VLA + 自定义 WBC，经同一 Safety Proxy 输出。
- [ ] **P1.4 实现 `switch_control` 会话内 VLA ↔ 遥操热切换**
  - 收到 `{"type":"switch_control","session_id":...,"target":"vla"|"teleop","prompt":"..."}`：
    - 切入 `vla` 前校验站稳态且未急停，调用 `policy.reset()`，成功回 `event(control_switched)`，否则回 `event(control_switch_rejected)`；
    - VLA 运行期间，收到 `target="teleop"`、手柄 `RT` 推杆或 `estop`，**立即剥夺 VLA 输出权**切回人工/阻尼。

**P1 验收标准**：在 `/m/assets` 上传 `.tar.gz` 策略包（含 `.pt` 或 `.onnx`）→ 网页实时看到冒烟终端日志并显示 `① 冒烟通过` → 去 `/m/workspace` 云仿真加载该策略跑通并点亮 `② 云仿真通过` → 可切入 VLA / 随时手柄抢回控制权。

---

## 阶段 P2：打通「路线 2 · 云端开发容器（Dev Container 单网关 `:8770`）」

> **目标**：支持 20 GB+ VLA 权重开发者直接在网页内嵌 VS Code 编码、流式上传、安装依赖并一键冻结提交验签。

### P2 适配项清单
- [ ] **P2.1 基于 `mvp/g1-dev-base:1.0` 派生云端开发容器镜像（保留原 1.03 GB 底座不动）**
  - `mvp/g1-dev-base:1.0` 作为 Layer 0 底座继续保留；在其之上通过 `FROM mvp/g1-dev-base:1.0` 派生平台开发容器镜像（如 `mvp/g1-dev-code:torch2.4`）：
    1. 安装 `code-server`（启动参数：`--bind-addr 0.0.0.0:8080 --auth none --disable-telemetry --disable-workspace-trust /workspace`）；
    2. 离线预装常用 AI 依赖（`torch` / `safetensors` / `transformers` / `onnxruntime` / `numpy`），避免无外网/Docker Hub 环境下用户重复拉取大包；
    3. 容器初始化 `/workspace` 时若不存在，自动拷贝 `sdk/tongrobot_vla_sdk.py` 与 `sdk/manifest.example.yaml`。
  - **三类镜像严格分工（互不污染）**：
    1. `mvp/b-edge:sonic-v1.2`（39 GB 常驻）：**仅专用于路线 1 默认 SONIC 遥操（仿真 + 真机，不含 VLA）**；
    2. `mvp/g1-dev-base:1.0` 派生镜像（含 `code-server`）：**仅专用于路线 2 CPU 开发容器**（在线编码、上传权重、本地纯物理协议自检与冻结）；
    3. 独立用户策略运行镜像 / 冻结镜像 `frozen_image_id`（`--network=none` 沙盒）：**专用于路线 2 用户自定义 VLA / WBC 的冒烟验签、云仿真与真机评测**（与路线 1 常驻遥操镜像解耦，经 B 端 Safety Proxy 与底层桥/SONIC 协作）。
- [ ] **P2.2 部署 B 端单网关 `:8770` 与强隔离防火墙**
  - 直接执行本包 `deploy/b-dev-gateway/` 内的现成脚本：
    1. `PLATFORM_A_IP=<Platform_A_IP> sudo bash deploy/b-dev-gateway/setup-b-firewall.sh`（创建固定网段 `telehub-dev-net 172.28.0.0/16`、屏蔽所有私网含 Orin `192.168.123.0/24`、仅放行 Platform A 访问 `:8770`、准备 `/data/telehub/workspaces` 与只读 `/data/telehub/shared_cache`）；
    2. `cd deploy/b-dev-gateway && docker compose up -d` 拉起 `telehub-dev-gateway`（监听 `:8770`，通过 Docker DNS `127.0.0.11` 动态转发 `/dev-env/<cid>/*` → `http://<cid>:8080/*`，零端口池、零 reload、支持 20 GB+ 零拷贝流式传输）；
    3. （可选加固）在 `:5561` 增加 `GET /dev/verify-token` 校验 `X-TeleHub-Dev-Token`，并取消 `deploy/b-dev-gateway/nginx.conf` 中 `auth_request /_verify_dev_token;` 注释。
- [ ] **P2.3 在 `:8765/control` 实现 5 条开发容器管理指令**
  - `dev_start`：若不存在则 `docker run -d --name <cid> --network telehub-dev-net --label telehub.managed=true --label telehub.env_id=<cid> --label telehub.user_id=<uid> --cpus=2.0 --memory=8g --pids-limit=256 --security-opt=no-new-privileges:true -v /data/telehub/workspaces/<cid>:/workspace -v /data/telehub/shared_cache:/opt/shared_cache:ro <image_id> code-server --bind-addr 0.0.0.0:8080 --auth none --disable-telemetry --disable-workspace-trust /workspace`（**严禁 `--gpus` 与 `--privileged`**）；若已 `STOPPED` 则 `docker start`。回 `event(dev_ready){container_id, route_path: "/dev-env/<cid>/", access_token, disk_used_mb, volume_path}`。
  - `dev_stop`：`docker stop <cid>`（保留 `/workspace`），回 `event(dev_stopped)`。
  - `dev_destroy`：幂等 `docker rm -f <cid>` + `rm -rf /data/telehub/workspaces/<cid>`，回 `event(dev_destroyed)`。
  - `dev_list`：查询所有 `telehub.managed=true` 容器状态与 `du -sm` 磁盘占用，回 `event(dev_list_resp){containers: [{container_id, status, disk_used_mb}]}`（供 A 端每 5 分钟及启动时自动清理孤儿容器）。
  - `dev_freeze`：打包 `/workspace` 为只读 `.tar.gz` + 计算 `sha256`（若安装了额外依赖则 `docker commit` 生成只读 `frozen_image_id`），回 `event(dev_frozen){container_id, sha256, frozen_image_id, bundle_url}`；随后 A 端自动触发 P1 `validate` 冒烟验签。

**P2 验收标准**：网页 `/m/assets` →「云端开发容器」一键启动 → 网页 `<iframe>` 无密码弹窗直进 VS Code → 流式上传大权重 → 点击「冻结版本并提交验证」自动跑通冒烟验签 → 休眠保盘 / 销毁删卷 / 孤儿对账均生效。

---

## 需 B 端与 A 端一次性对齐的 3 个配置项

| 项目 | 当前 A 端默认值 | 需要 B 端确认 |
| :--- | :--- | :--- |
| **B 端 IP 与端口** | `EDGE_B_HOST` / `:8765` / `:8770` / `:5561` | 确认 B 端内网 IP 及三端口均对 Platform A 放行 |
| **预置基础镜像列表** | `mvp/g1-dev-base:1.0` + `mvp/b-edge:sonic-v1.2` | 已在 `backend/app/catalog.py` 对齐 B 端实际 2 套镜像（路线 2 仅可选 `mvp/g1-dev-base:1.0`） |
| **冻结产物下载 URL** | `bundle_url`（由 B 在 `dev_frozen` 返回） | 确认 B 端暴露只读静态下载路径（或上传回 A 端），确保 `validate` 与 `connect.runtime` 可拉取 |
