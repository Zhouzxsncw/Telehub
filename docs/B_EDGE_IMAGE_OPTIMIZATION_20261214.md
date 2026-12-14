# TeleHub B 端镜像优化与 `dev_live` 宿主挂载交接方案（2026-12-14）

> 本文档与 [telehub_b_edge_hotfix_20261214.zip](../telehub_b_edge_hotfix_20261214.zip) 完全同步，按最新架构共识整理，可直接交由 B 端同学按步骤落地：
> - **策略 1（冻结路线一镜像）**：`mvp/b-edge:sonic-v1.2-slim-bundle-20261211` **原封不动不重打**，8 个 `dev_live` 调度/仿真/相机文件以宿主机目录挂载方式接入 `b-edge-real`（与现有 `client_patch_20261211` 做法一致，重建容器不丢改动，零影响路线一）。
> - **策略 2（重打用户开发容器镜像）**：基于现有 `mvp/g1-dev-base:1.0` 增量构建新版 `mvp/g1-dev-base:1.0`（保留 `1.0-rollback-20261214` 回滚标签），内置最新 SDK、`telehub` CLI、`curl/git/wget`、Miniconda 及清华 pip/conda 源。
> - **策略 3（宿主机与 C 端基线）**：补齐宿主机 `DOCKER-USER` 防火墙规则；C 端 Orin 保持已修复的 `devices.controlled.yaml`；附路线一纯原地转向的可选 5 行补丁说明（默认不碰路线一）。

---

## 一、压缩包目录结构

```text
telehub_b_edge_hotfix_20261214/
├── README_B_HANDOFF.md                         # 本交接文档
├── dev_base/                                   # 1. 重打用户开发镜像 mvp/g1-dev-base:1.0
│   ├── Dockerfile.dev-base                     # 增量 Dockerfile（SDK + CLI + curl/git/wget + Miniconda + 清华源）
│   └── build_dev_base.sh                       # 一键备份回滚标签、构建并自检验证
├── dev_live_patch/                             # 2. b-edge-real 宿主机挂载补丁（冻结路线一镜像不重打）
│   ├── docker-compose.dev-live.override.yml    # Compose override，挂载以下 8 个文件
│   ├── apply_to_container.sh                   # （备用）直接热覆盖运行中 b-edge-real 并重启双端口
│   ├── executor.py                             # /workspace/src/edge_executor/executor.py
│   ├── config.yaml                             # /workspace/src/edge_executor/config.yaml
│   ├── config_sim.yaml                         # /workspace/src/edge_executor/config_sim.yaml
│   ├── start_b.sh                              # /workspace/src/tools/start_b.sh（自动双启 :8765 + :8768）
│   ├── dev_live_runner.py                      # /workspace/src/tools/dev_live_runner.py
│   ├── start_orin_camera.py                    # /workspace/src/tools/start_orin_camera.py
│   ├── camera_cache_writer.py                  # /opt/TongRobot/.../tongrobot_bridge_sim/camera_cache_writer.py
│   └── simulator.py                            # /opt/TongRobot/.../tongrobot_bridge_sim/simulator.py
├── sdk/                                        # 供 dev_base/Dockerfile.dev-base 拷入的最新平台 SDK 与 CLI
│   ├── tongrobot_vla_sdk.py                    # 含 DEX3_DDS_TO_GROOT_STATE_IDX=[3,4,5,6,0,1,2] + 左手耦合修复
│   └── telehub                                 # 最新版 /usr/local/bin/telehub CLI
└── diffs/                                      # 相对原始镜像文件的 diff -u（便于代码审阅）
```

---

## 二、任务 1：重建用户开发容器镜像 `mvp/g1-dev-base:1.0`

当前实查 `mvp/g1-dev-base:1.0`（`2dfcdf8767a4`）存在 4 处缺口：SDK 为 12/08 旧版（缺 Dex3 手部关节顺序修复）、`telehub` CLI 为 12/11 旧版、缺少 `curl/git/wget`、未预装 Conda 与国内源。

### 一键构建与自检（B 端宿主机执行）

```bash
unzip -o telehub_b_edge_hotfix_20261214.zip -d /tmp/telehub_hotfix
cd /tmp/telehub_hotfix
bash dev_base/build_dev_base.sh
```

脚本会自动完成：
1. 将原镜像备份为 `mvp/g1-dev-base:1.0-rollback-20261214`（随时可 `docker tag` 回滚）；
2. 基于 `mvp/g1-dev-base:1.0` 增量构建（不删现有层）：
   - `apt-get install -y curl git wget ca-certificates`；
   - 从清华镜像预装 Miniconda 至 `/opt/miniconda3`（全局加入 `PATH`，默认配置清华 `conda` 通道与 `/etc/pip.conf` 清华 PyPI 源）；
   - 覆盖 `/opt/telehub/sdk/tongrobot_vla_sdk.py` 与 `/usr/local/bin/telehub`（`chmod +x`）；
3. 自动运行 `docker run --rm` 冒烟校验：`which curl git wget conda telehub code-server` + `DEX3_DDS_TO_GROOT_STATE_IDX` 校验。

> 新建的开发容器立即生效；已运行的旧容器（如 `dev_u1_4ecf73`）不受影响。

---

## 三、任务 2：`b-edge-real` 冻结路线一镜像 + 宿主机挂载 8 个 `dev_live` 文件

`mvp/b-edge:sonic-v1.2-slim-bundle-20261211` **无需重打镜像**，路线一原有代码与权重完全不动。

### 8 个挂载文件改动说明

| 宿主机文件 (`dev_live_patch/`) | 容器内挂载路径 | 核心改动 |
| :--- | :--- | :--- |
| `executor.py` | `/workspace/src/edge_executor/executor.py` | 支持 `EDGE_CONFIG`/`EDGE_CLIENT_LOG` 双端口隔离；真机 `dev_live` 强制 `--wait-confirm-after-ramp` + Dex3 实体网口；通用 BYOS 场景包装；3pkg 动作与仿真相机控制 |
| `config.yaml` | `/workspace/src/edge_executor/config.yaml` | `video_hz=30`、`dev.pids_limit=4096`、`hand_kp=1.5/kd=0.1`、真机 Dex3 `enxec1ac313b4d9 / domain 0`、放宽 GPU 内存/SHM |
| `config_sim.yaml` | `/workspace/src/edge_executor/config_sim.yaml` | 新增 `:8768` 纯云仿真并发实例配置（`real_enabled: false`、`teleop_pub_port: 15566/15567`） |
| `start_b.sh` | `/workspace/src/tools/start_b.sh` | 容器自启时自动同时拉起 **`:8765`（真机主实例）** 与 **`:8768`（云仿真并发实例）** 两个 `executor.py` |
| `dev_live_runner.py` | `/workspace/src/tools/dev_live_runner.py` | 50Hz/30Hz 异步调度、双向 Dex3 DDS、脚踝 1.5x 增益、4010 手腕保险丝、完整 3pkg 状态机、`max_roll/pitch=None` 真机入场门禁、`sim_reset` 防退出加固 |
| `start_orin_camera.py` | `/workspace/src/tools/start_orin_camera.py` | 启动 `camera_4` 后自动调 Orin `channel_command` 拉起 `bulk_camera`（`:5559`） |
| `camera_cache_writer.py` & `simulator.py` | `/opt/TongRobot/tongrobot_bridge_platform/tongrobot_bridge_sim/*.py` | 第三视角 1280×720 HD / 30fps，以及 `:5565` 自由轨道/固定机位相机 RPC |

### 落地部署方式（在 B 端 `/home/hh/workspaces/MVP_DEV/B_edge` 执行）

```bash
# 1. 将 8 个文件与 override 配置拷贝到 B 端宿主机固定目录
mkdir -p /home/hh/workspaces/MVP_DEV/B_edge/dev_live_patch
cp -a /tmp/telehub_hotfix/dev_live_patch/* /home/hh/workspaces/MVP_DEV/B_edge/dev_live_patch/
chmod +x /home/hh/workspaces/MVP_DEV/B_edge/dev_live_patch/start_b.sh \
         /home/hh/workspaces/MVP_DEV/B_edge/dev_live_patch/start_orin_camera.py \
         /home/hh/workspaces/MVP_DEV/B_edge/dev_live_patch/dev_live_runner.py

# 2. 使用 compose override 启动（原 docker-compose.bundle.yml 和 19.1GB 镜像零修改）
cd /home/hh/workspaces/MVP_DEV/B_edge
docker compose -f docker-compose.bundle.yml -f dev_live_patch/docker-compose.dev-live.override.yml up -d
```

> **注意**：在确认无真机会话运行后再执行 `up -d`；启动后验证 `ps aux | grep executor.py` 应同时看到 `:8765` 与 `:8768` 两个进程，且 `start_orin_camera.py` 输出 `Orin camera_4 已在出帧 (192.168.123.164:5559)`。

---

## 四、任务 3：宿主机 / C 端运维核对项

1. **B 端宿主机防火墙隔离 Orin 网段（建议立即核查）**
   - 此前实测开发容器 `dev_u1_*` 内可连通 `192.168.123.164:22`；请在宿主机核查/补齐 `DOCKER-USER` 规则，禁止 `telehub-dev-net` 访问 `192.168.123.0/24`（仅放行 Platform A 与外网 PyPI/Conda）。
2. **C 端 Orin 相机配置固化**
   - 保持 `/home/unitree/c_controlled_release_20261211_v4/deploy/devices.controlled.yaml` 为已修复的 `version: 1`（RealSense `camera_4` 序列号 `317622072975`），避免被空桩 `devices: {}` 覆盖。
3. **（可选，不影响路线一现有功能）路线一「纯原地转向」小问题说明**
   - 实查宿主机 `/home/hh/workspaces/MVP_DEV/B_edge/client_patch_20261211/run_sonic_mujoco_tongrobot.py` 第 2571 行：
     - **边走边转**（`mode_id != IDLE`）完全正常；
     - 仅当**原地站立不迈步、单独推右摇杆或按 `Shift+Q/E` 转向**时，因 `if mode_id == int(LocomotionMode.IDLE): planner_ctrl.set_command(mode=LocomotionMode.IDLE)` 未传入 `facing_direction`，会导致原地转向无响应。
   - **默认可不改**；若后续想让路线一也支持原地转向，只需将该行改为：
     ```python
     planner_ctrl.set_command(
         mode=LocomotionMode.IDLE,
         target_vel=-1.0,
         target_height=-1.0,
         movement_direction=(0.0, 0.0, 0.0),
         facing_direction=(float(fc[0]), float(fc[1]), float(fc[2])),
     )
     ```
