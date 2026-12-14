# TeleHub B 端镜像与运行环境优化清单（2026-12-14）

> 本文档与 [telehub_b_edge_hotfix_20261214.zip](../telehub_b_edge_hotfix_20261214.zip) 完全同步，整理了本次 `dev_live`（云端开发容器直连云仿真 + 真机，3pkg 双 GR00T VLA + SONIC + Dex3-1）全链路实测通过后的 **全部 B 端镜像合入项**。
>
> **目标镜像**：
> 1. `mvp/b-edge:sonic-v1.2-slim-bundle-*`（主执行容器 `b-edge-real`）
> 2. `mvp/g1-dev-base:1.0`（用户云端 GPU 开发容器基础镜像）
> 3. B 端宿主机 / C 端 Orin 运维基线

---

## 一、`mvp/b-edge`（`b-edge-real`）镜像必合入文件（7 个）

压缩包 `files/` 目录已包含这 7 个线上实测通过的完整文件，直接合入 B 端仓库并重打镜像即可：

### 1. `/workspace/src/edge_executor/executor.py`
- **真机 / 仿真双实例隔离支持**：支持 `EDGE_CONFIG`（区分 `config.yaml` `:8765` 真机实例与 `config_sim.yaml` `:8768` 纯仿真实例）与 `EDGE_CLIENT_LOG` 环境变量，使真机占用 `:8765` 时其他用户仍可通过 `:8768` 并发运行云仿真。
- **真机 `dev_live` 安全硬门禁**：`backend == "real"` 启动 `dev_live_runner.py` 时强制传入 `--real --wait-confirm-after-ramp --release-active-mode`，平滑起身到达 `DEFAULT_ANGLES` 后必须等待人工确认（`ramp_confirm`）才进入 RL；真机 Dex3-1 手部 DDS 走 `dev_live_real_hand_dds_interface: enxec1ac313b4d9`、`dev_live_real_hand_dds_domain: 0`。
- **通用 BYOS 自定义场景包装 (`_build_byos_wrapped_scene`)**：自动加载开发容器 `/workspace/scene/` 中的用户场景 XML、剔除冲突 `<compiler>/<option>`、`<include>` 平台标准 G1 机器人并绑定 1280×720 `camera_third`。
- **完整 3pkg 控制透传**：默认启动槽位为 `3`（SONIC 稳态站立），支持 `teleop`、`dev_slot`（1=Pick/2=Place/3=SONIC）、`dev_action`（`hold`/`carry`/`stow`/`sim_reset`）及云仿真专属 `sim_camera`（自由轨道拖拽/缩放 + 固定机位切换）。

### 2. `/workspace/src/edge_executor/config.yaml` & `config_sim.yaml`
- **`config.yaml`（`:8765` 真机 + `dev_*` 主实例）**：
  - `video_hz: 30`（第一人称与第三视角 30 FPS）
  - `dev.pids_limit: 4096`（修复 PyTorch/OpenMP `libgomp: Thread creation failed`）
  - `dev.dev_live_hand_kp: 1.5`、`dev.dev_live_hand_kd: 0.1`（对齐 C++ `dex3_hands.hpp` 柔顺抓握，避免 20.0 刚度弹飞物体）
  - `dev.dev_live_real_hand_dds_interface: enxec1ac313b4d9`、`dev.dev_live_real_hand_dds_domain: 0`
  - `dev.gpu_mem_limit` / `dev.gpu_shm_size` 放宽至满足双 GR00T 2B + CUDA 常驻
- **`config_sim.yaml`（`:8768` 纯云仿真并发实例）**：
  - `ws_port: 8768`、`real_enabled: false`、`a_disconnect_policy: stop_session`
  - `teleop_pub_port: 15566`、`teleop_out_port: 15567`（与 `:8765` 零端口冲突）
  - 建议在 `docker-compose.bundle.yml` / `start_b.sh` 中随容器启动同时拉起 `:8765` 和 `:8768` 两个 `executor.py` 进程。

### 3. `/workspace/src/tools/dev_live_runner.py`
- **与本地 GPU 3pkg 严格 bit-exact 对齐**：
  - 50 Hz 非阻塞 SONIC 主循环 + 30 Hz Action Chunk 异步消费（`execute_horizon=16`，第 11 步触发预取，`infer_trigger.wait(timeout=0.1)` 严格 `continue` 防止 5.5 Hz 频繁刷块抖动）；
  - 双脚踝增益强化 `driver.kp[[4, 10]] *= 1.5; driver.kd[[4, 10]] *= 1.5`；
  - 双向 Dex3-1 手部 DDS（`_HandBridge`）：`kp=1.5, kd=0.1`、`MAX_DELTA_Q=0.25`、Unitree 电机模式 `(i & 0x0F) | (0x01 << 4)` 及左右手真实限位，并实时回传 7-DOF 实测手指角；
  - `VLA_PREP` 期间保持 `ub_wait = hold_upper_cur`（不回弹到 `relaxed_upper`）；
  - 完整 3pkg 状态机（`TELEOP / VLA_RUN / TELEOP_HOLD / CARRY_POSE / STOW / RESETTING`），`CARRY_POSE_LEFT_MJ` 对齐 3pkg `LEFT_CARRY_UPPER_BODY_POSITION`；
  - 4010 手腕（`il=25..28`）在全状态统一安全限幅（解决按 `B` 锁持物触发 `raw_action[il=27] > 6.50` 误跳闸），下肢/腰/肩/肘（`il=0..24`）保持严格 `6.5 / 7.5` 保险丝；
  - 移除 `TELEOP/HOLD/STOW` 重复 `driver.observe()`（根治「走一步抖三步」）。
- **真机 `wait_confirm` & 入场门禁对齐路线一**：
  - `verify_ready_for_policy()` 显式传 `max_roll_deg=None, max_pitch_deg=None`（对齐 `run_sonic_mujoco_tongrobot.py --ready-max-roll 0 --ready-max-pitch 0`，解决 G1 真机站立自然前倾 ~5° 触发 `|pitch| > 3.50 deg` 误急停，同时保留 `max_gravity_z=-0.90` + 位置/速度/角速度全部门禁）；
  - `RESETTING` 状态避免无保护 `observe()/hold_pose()`，解决仿真 `LB+RB+Start` 三键归位偶发 `rc=1` 退出。

### 4. `/workspace/src/tools/start_orin_camera.py`
- 启动 `camera_4`（`ws://{HOST}:3000/ws` `camera_start`）后，自动通过 ZMQ `:5555` 发送 `channel_command` (`{"action": "start", "name": "bulk_camera"}`) 拉起 `:5559` 广播通道（解决 Orin `bridge_commissioning.yaml` 中 `bulk_camera.auto_start=false` 导致相机已采帧但 `:5559` 无监听的问题）。

### 5. `/opt/TongRobot/tongrobot_bridge_platform/tongrobot_bridge_sim/camera_cache_writer.py` & `simulator.py`
- 提升 `camera_third` 第三视角至 1280×720 HD 与 30 FPS；
- 增加 `:5565` RPC 的 `set_camera`（自由轨道拖拽/缩放 + 固定机位切换）与 `list_cameras` 分发。

---

## 二、`mvp/g1-dev-base:1.0`（用户云端开发容器基础镜像）建议优化项

1. **同步最新平台 SDK（已附于压缩包 `files/opt/telehub/sdk/`）**：
   - `/opt/telehub/sdk/tongrobot_vla_sdk.py`：修复 `DEX3_DDS_TO_GROOT_STATE_IDX = [3, 4, 5, 6, 0, 1, 2]` + 左手耦合 `lh[5]=lh[3], lh[6]=lh[4]`（与本地 GPU GR00T 观测差 `0.00e+00`）；
   - `/usr/local/bin/telehub`（来自 Platform A `sdk/telehub_cli.py`）：内置最新版 `telehub check / sim / real / status / stop` CLI。
2. **预装基础工具与常用 Python 依赖**：
   - 基础系统包补装 `curl`、`git`、`wget`、`ffmpeg`、`libgl1`、`libglib2.0-0`（当前镜像缺 `curl`，排查网络不便）；
   - 可选预置 Conda/Miniconda（`/opt/miniconda3`）或清华源 `pip.conf`（`https://pypi.tuna.tsinghua.edu.cn/simple`），避免用户每次创建容器重新下载安装 Miniconda。
3. **默认容器配额（`dev_start`）**：
   - `--pids-limit 4096`（原 `256` 必触发 PyTorch/OpenMP 线程上限报错）；
   - `--shm-size 16g`、`--gpus all`，保留外网 PyPI 出口。
4. **场景模板 `scene.xml` 注意事项**：
   - 若镜像内置默认 `scene.xml`，确保 `<map znear="0.004" zfar="50" />`（避免 `znear=0.05 × extent=6m = 30cm` 导致第一视角近处物体与手掌被裁切）。

---

## 三、B 端宿主机 & C 端 Orin 运维基线（3 项）

1. **路线 1 只读挂载文件原地转向修复**：
   - 文件：`/opt/GR00T-WholeBodyControl/install_scripts/run_sonic_mujoco_tongrobot.py`（约第 2526 行 `--stdin-json` 中 `mode_id == IDLE` 分支），改为传入 `facing_direction=(float(fc[0]), float(fc[1]), float(fc[2]))`，同步修复路线 1 网页/手柄原地转向。
2. **B 端宿主机防火墙隔离 Orin 真机网段（`setup-b-firewall.sh`）**：
   - 实测开发容器 `dev_u1_*` 内可连通 `192.168.123.164:22`；请在宿主机补齐 `DOCKER-USER` 规则，禁止 `telehub-dev-net` 访问 `192.168.123.0/24`（仅放行 A 端 API 与外网 PyPI）。
3. **C 端 Orin 受控版设备配置固化**：
   - 确保 `/home/unitree/c_controlled_release_20261211_v4/deploy/devices.controlled.yaml` 包含 `version: 1` 及 RealSense `camera_4` 绑定（而非空桩 `devices: {}`）；重启 `tongrobot-controlled-idle-c.service` 后在 120 秒许可窗口内执行 `c_rep_reset_estop.py --yes` 并调用 `start_orin_camera.py`。

---

## 四、一键恢复（若 `b-edge-real` 重建）

解压 [telehub_b_edge_hotfix_20261214.zip](../telehub_b_edge_hotfix_20261214.zip) 后在 B 端宿主机执行：

```bash
bash apply_to_container.sh b-edge-real
```
