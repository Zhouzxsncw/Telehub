# C 端 / B 端纯无线 Dex3-1 灵巧手与 `a83d62c` 适配修改记录（2026-12-16）

> **目的**：基于 C 端最新交付包 `tongrobot_c_orin_handover_20261216_a83d62c.tar.gz`（`feature/unitree-g1-deploy @ a83d62c`），打通 **纯 Wi-Fi 下的 29-DOF SONIC 运控 + D455 相机 + 14-DOF Dex3-1 灵巧手双向转发**，彻底解除 B 端对有线网卡 `enp128s31f6` 直连 CycloneDDS domain 0 的依赖；同时保证 **有线 / 无线无缝切换零影响**。

---

## 一、有线 ↔ 无线切换兼容性结论

**切回有线模式不会有任何负面影响（反而更简洁统一）：**
- Dex3-1 灵巧手读写已全部收敛到 C 端 Orin Bridge 的 ZMQ 通道（`:5556` 状态发布、`:5558` 控制流下发），B 端不再直接访问机器人内网 CycloneDDS domain 0。
- Orin Bridge 监听 `0.0.0.0:{5555,5556,5558,5559}`，**Wi-Fi 口（`wlx140a02f31b0a = 192.168.50.71`）与有线口（`enP8p1s0 = 192.168.123.164`）提供完全相同的协议栈**（本次已对两个 IP 均完成端到端实测验证）。
- 如需切回有线直连，只需在 A 端 `backend/.env` 将 `REAL_ORIN_HOST`（或在工位配置中）切为 `192.168.123.164` 即可；`start_orin_camera.py` 默认探测 `192.168.50.71` 并在不可达时自动回退 `192.168.123.164`；`dev_live_runner.py` 也保留了 `--hand-mode dds` 兼容旧版仿真（`lo:1`）和有线直连。

---

## 二、已留存备份清单

### 1. C 端 Orin（`unitree@192.168.50.71` / `192.168.123.164`）
| 备份路径 | 说明 |
| :--- | :--- |
| `/home/unitree/c_controlled_release_20261211_v4` | 原运行版本完整保留（含 `.bak_20261216_gil`），未做删除 |
| `/home/unitree/TongRobot.bak_20261216_dex3/` | 升级前 `/home/unitree/TongRobot` 源码全量备份（不含 `.venv`） |
| `~/.config/systemd/user/tongrobot-controlled-idle-c.service.bak_20261216_dex3` | 原 systemd 服务单元文件 |
| `/home/unitree/TongRobot/tongrobot_bridge_platform/extensions/safety_standby/controlled_start.py.bak_a83d62c_orig` | `a83d62c` 原始 `controlled_start.py` |
| `/home/unitree/TongRobot/tongrobot_bridge_platform/extensions/safety_standby/run_controlled_bridge.py.bak_a83d62c_orig` | `a83d62c` 原始 `run_controlled_bridge.py` |

### 2. B 端主机（`hh@192.168.50.248`）
| 备份路径 | 说明 |
| :--- | :--- |
| `/home/hh/workspaces/MVP_DEV/B_edge/backups/backup_20261216_wireless_dex3/` | 完整备份修改前的 `docker-compose.bundle.yml`、`dev_live_patch/`、`client_patch_20261211/` |
| `/home/hh/workspaces/MVP_DEV/B_edge/client_patch_20261211/zmq_transport.py.bak_20261216_wireless_dex3` | 合并 Dex3 接口前的原 B 端自定义 `zmq_transport.py` |

---

## 三、具体修改记录

### A. C 端 Orin 修改详情
1. **同步主线 `a83d62c` 代码至 `/home/unitree/TongRobot`**
   - 使用 `rsync -a --delete --exclude='.venv' --exclude='.git' --exclude='watchdog'` 同步交付包 `TongRobot/`，保留 `.venv` 可编辑绑定与 `watchdog/`。
   - 在 Orin `.venv` 通过 `test_gil_hotpath_perf.py` + `test_gripper_control.py` 共 **13/13** 单元测试。
2. **部署受控配置 `/home/unitree/TongRobot/tongrobot_bridge_platform/extensions/safety_standby/deploy/`**
   - `bridge_commissioning.yaml`：基于交付包 `bridge_commissioning_with_dex3.yaml.example` 生成，开启 `hardware.grippers`（`left_hand` / `right_hand`，`driver: unitree_dex3`，7-DOF 限位与 `max_delta_q=0.25`、`kp=1.5`、`kd=0.1`），设置 `unitree.network_interface: enP8p1s0` 与 `sdk_python_path: /home/unitree/TongRobot/.venv/lib/python3.12/site-packages`。
   - `devices.controlled.yaml` & `standby_settings.controlled.json`：沿用原线上 D455 `camera_4` + Livox 绑定与本地 worker 权重配置。
3. **修复 `extensions/safety_standby/` 3 处嵌套路径与 permit 钩子问题（未改 `tongrobot_bridge_core/` 核心）**
   - `controlled_start.py`：
     - `release_digest(root, config)` 兼容 `extensions/safety_standby/` 嵌套目录（自动识别 `platform_root = root.parents[1]`，对核心 `tongrobot_bridge_core`/`tongrobot_bridge_unitree`、扩展脚本与 `deploy/*.{yaml,json}` 计算统一 SHA256，且 `worker/local_sonic_worker` 存在时纳入）。
     - `VerifiedPermit` 补齐 `require_reset_authorized()` 方法，解决 `hooks_adapter.py:62` 在 `reset_estop` 时因缺少该方法报 `AttributeError` 的问题。
   - `run_controlled_bridge.py`：
     - 兼容接收 `--local-standby-settings` 参数；
     - `ZmqBridgeServer(..., no_auto_start=False)`，恢复 `camera_4` 随桥自动启动。
4. **更新 `~/.config/systemd/user/tongrobot-controlled-idle-c.service`**
   - 切换为 `python -u -m extensions.safety_standby.run_controlled_bridge`（`PYTHONPATH=/home/unitree/TongRobot/tongrobot_bridge_platform:/home/unitree/TongRobot`，保留 `LD_LIBRARY_PATH=...:/home/unitree/TensorRT/lib`）。
   - 执行新 `v4_resign_permit.py` 重签 permit（`release_digest: 8b106d53...`）并启动服务。

### B. B 端（`b-edge-real`）修改详情
1. **升级 `/opt/TongRobot` 客户端 SDK（不重打基础镜像，采用宿主机只读挂载）**
   - 从 `a83d62c` 提取 `TongRobot/tongrobot/` 与 `configs/unittree_g1_sdk.yaml`（含 `hardware.grippers` 定义）至 `/home/hh/workspaces/MVP_DEV/B_edge/dev_live_patch/tongrobot_sdk_a83d62c/`。
   - 在 `dev_live_patch/docker-compose.dev-live.override.yml` 增加两条只读挂载：
     - `./dev_live_patch/tongrobot_sdk_a83d62c/tongrobot:/opt/TongRobot/tongrobot:ro`
     - `./dev_live_patch/tongrobot_sdk_a83d62c/unittree_g1_sdk.yaml:/opt/TongRobot/configs/unittree_g1_sdk.yaml:ro`
2. **合并 `client_patch_20261211/zmq_transport.py`（保留 B 端所有抗断链补丁 + 合入 Dex3 接口）**
   - 在原 `client_patch_20261211/zmq_transport.py` 基础上，保留全部 `SUB stream self-heal`、`request_stats`、`acquire_sonic_idle_probe`、`sonic_idle_frame` 逻辑；
   - 合入 `a83d62c` 新增的 `gripper_cmd_to_proto`、`GripperCommand`、`set_gripper_command()`、`stream_gripper_command()`，并同步副本到 `tongrobot_sdk_a83d62c/tongrobot/transport/zmq_transport.py`。
3. **适配 `dev_live_patch/dev_live_runner.py`**
   - 新增 `_TongRobotHandBridge(robot, kp, kd)`（与原 `_HandBridge` 完全同接口 `get_measured()` / `send()`）：
     - `get_measured()` 通过 `robot.get_gripper_state("left_hand"|"right_hand")` 读取 `:5556` 实测 7-DOF 关节角，并基于时间戳递增 + 本地单调时钟判鲜（免疫 B↔C 系统时钟偏差）。
     - `send(left_q, right_q)` 保留 `[MIN_LIMITS, MAX_LIMITS]` 限位裁剪与 `MAX_DELTA_Q=0.25` 平滑限幅后，调用 `robot.stream_gripper_joints(...)` 经 `:5558` 同 lease 并发流式下发（无 lease 时安全跳过）。
   - 新增 `--hand-mode {auto,bridge,dds}` 参数（保留 `--hand-dds` 向后兼容）。
4. **适配 `dev_live_patch/executor.py`、`config.yaml`、`start_orin_camera.py`**
   - `config.yaml`：新增 `real_host: 192.168.50.71` 与 `dev.dev_live_real_hand_mode: bridge`。
   - `executor.py`：真机 `dev_live` 默认传 `--hand-mode bridge`（不再依赖有线网卡 `enp128s31f6`），仿真保持 `--hand-mode dds --hand-dds --hand-dds-interface lo --hand-dds-domain 1`；`_reset_real_estop_to` 默认回退 host 更新为 `192.168.50.71`。
   - `start_orin_camera.py`：
     - 默认优先探测 `192.168.50.71:5555`，不可达自动回退 `192.168.123.164`（若显式设置 `ORIN_BRIDGE_HOST` 则按环境变量）；
     - 调整为先 `ensure_bulk_camera_channel()` 再请求 `camera_start`（重试时先 `camera_stop` 再 `camera_start`），修复 `bulk_camera` 后启动导致未收到 `_camera_targets` 的时序竞态。
5. **修复 `dev_gateway` 跨机打开开发容器 `403 Forbidden` 并重建 `b-edge-real`**
   - 从宿主机复制并保存 `/home/hh/workspaces/MVP_DEV/B_edge/dev_live_patch/dev_gateway_config.yaml`，在 `allow_cidrs` 中补充现场 Wi-Fi 网段 `192.168.50.0/24`（原镜像内仅含 `127.0.0.1/32`、`10.151.43.59/32`、`192.168.123.0/24`，重建后会丢失临时改动）。
   - 在 `dev_live_patch/docker-compose.dev-live.override.yml` 增加 `./dev_live_patch/dev_gateway_config.yaml:/workspace/src/dev_gateway/config.yaml:ro` 只读挂载。
   - 使用 `docker compose -f docker-compose.bundle.yml -f dev_live_patch/docker-compose.dev-live.override.yml up -d` 完成重建并验证 `healthy`（同时容器内自启动已输出 `Orin camera_4 已在出帧 (192.168.50.71:5559)`）；从 A 端 `192.168.50.88` 实测 `http://192.168.50.248:8770/dev-env/dev_u1_c31d84/` 返回 `HTTP/1.1 302 Found -> ./?folder=/workspace`。

---

## 四、端到端实测验证结果

| 验证项 | 实测结果 |
| :--- | :--- |
| C 端 Orin 服务状态 | `tongrobot-controlled-idle-c.service` `active (running)`，PID 22169 |
| C 端 Orin 实时 3s CPU（200 Hz 状态+IMU+双灵巧手） | 总计 **49.0%**（`g1-zmq-pub` 35.6%，GIL 剩余 >60%） |
| C 端 Wi-Fi `:5556` 出帧率与抖动 | `robot_state = 220.2 Hz`, `imu = 219.5 Hz`, `max_imu_gap = 7.62 ms` |
| B 端经 **Wi-Fi (`192.168.50.71`)** 读 Dex3 | `gripper_stream=True`, `mode_machine=5`, `fresh=True`，7-DOF 左右手实测关节角正常 |
| B 端经 **有线 (`192.168.123.164`)** 读 Dex3 | `gripper_stream=True`, `mode_machine=5`, `fresh=True`，与 Wi-Fi 完全一致 |
| B 端经 Wi-Fi 收 D455 相机 (`192.168.50.71:5559`) | `Orin camera_4 已在出帧 (192.168.50.71:5559)`，`640x480 JPEG 28.9 KB` |
| B 端 `ZMQTransport` 合并校验 | `acquire_sonic_idle_probe` + `set_gripper_command` + `stream_gripper_command` 均就绪 |
| B 端本地仿真栈 (`127.0.0.1:5555`) | 正常连接与状态读取，无回归 |

---

## 六、补充升级（方案 3）：主线 `a83d62c` 完整接入 C 端本地 SONIC 站立接管与 50 Hz Dex3 节流缓存

> **目标**：在保留主线 `a83d62c` 全部能力（无线/有线 Dex3-1 灵巧手转发、GIL 优化、D455 隔离通道）的前提下，完整恢复 C 端 `local_sonic_worker` 断链/退场站立接管与 `auto_handback` 无缝交还能力（无论走有线还是无线均生效）。

### 1. 新增备份（C 端 Orin，全部 `*.bak_20261216_standby`）
- `tongrobot_bridge_core/config.py.bak_20261216_standby`
- `tongrobot_bridge_core/control_stream.py.bak_20261216_standby`
- `tongrobot_bridge_unitree/backends.py.bak_20261216_standby`
- `extensions/safety_standby/{local_standby_runtime,hooks_adapter,run_controlled_bridge}.py.bak_20261216_standby`

### 2. 具体修改
1. **`tongrobot_bridge_core/config.py`**：补齐 `ControlStreamConfig` 的 `auto_handback`、`handback_probe_ms`、`handback_min_frames`、`handback_min_hz`、`handback_probe_abandon_ms`、`handback_max_lower_gap_rad`、`handback_max_upper_gap_rad`、`policy_live_ttl_ms` 配置项及校验。
2. **`tongrobot_bridge_core/control_stream.py`**：合并 `v4` 的完整 `LocalStandby` 仲裁、`acquire_lease(sonic_idle_probe=True)`、`reject_probe`、`remote_attach`、`_maybe_handback_probe`、`_standby_on_release` 与 `snapshot()`（含 `local_standby` / `probe` / `attach` / `last_estop_*`）；通过 `configure_local_standby(..., standby_cls=...)` 依赖注入保持核心零 `extensions/` 导入，同时完整保留 `kind == "gripper"` 与 `damp_grippers()`。
3. **`tongrobot_bridge_unitree/backends.py`**：
   - 恢复 `RLock` 版 `_lowcmd_write_lock`、`_record_fallback_observation()`（基于 `_FastLowState` + 原生 `crc_aarch64.so` `crc32_core` 校验）、`get_local_fallback_snapshot()` 与 `_record_seq_dds_write()` 的 `dds_written_sequence` 追踪。
   - 对 `_extract_grippers()` 增加 **50 Hz（20 ms）节流缓存**，消除 200 Hz 下每秒 400 次纯 Python `HandState_` 反序列化导致的 ~20% CPU 开销。
4. **`extensions/safety_standby/{local_standby_runtime,hooks_adapter,run_controlled_bridge}.py`**：
   - `run_controlled_bridge.py` 启动前先锁存初始急停（`engage_estop(source="controlled_start")`），加载 `standby_settings.controlled.json` 构造 `StandbyRuntime`（拉起 `local_sonic_worker` 与 `/run/user/1000/tongrobot-controlled-idle/control.sock`），并经 `build_safety_hooks(standby_provider=...)` 注入 `OutputGate` / `StandbyController`。
   - `hooks_adapter.py` 的 `check_write()` 对齐 `sb.local_context.allowed`、`estop` 锁存与启动前 `fresh_ready` 门禁。

### 3. 实测验证结果（三者同时运行：200 Hz 状态/IMU + 50 Hz Dex3-1 + 50 Hz 本地 SONIC 接管 + D455 相机）
| 验证项 | 实测结果 |
| :--- | :--- |
| 单元测试（GIL + Dex3 + ControlStream + Core 解耦） | **45/45 全部通过** |
| `local_sonic_worker` 与 `control.sock` | 正常运行，`source=REMOTE, fresh_ready=True, error=None, seq +149/3s`（50.0 Hz） |
| `REP control_status` | `estopped=True, local_standby.source=REMOTE, fresh_ready=True, probe_enabled=True` |
| Orin `run_controlled_bridge` 3s 稳态 CPU | 总计 **44.6%**（`g1-zmq-pub` **21.6%**，`c-sonic-standby` **12.0%**，GIL 余量 **~65%**） |
| B 端纯 Wi-Fi（`192.168.50.71`）`:5556` | `state=216.9 Hz, imu=216.4 Hz, max_imu_gap=10.19 ms`, `grippers=['left_hand', 'right_hand']` |
| B 端 `_TongRobotHandBridge` Wi-Fi 实测 | `fresh=True`，7-DOF 左右手实测关节角实时刷新 |
| B 端 Wi-Fi D455 相机（`:5559`） | `Orin camera_4 已启动并出帧 (192.168.50.71:5559)` |

---

## 七、一键回滚指南（如需恢复原状）

### 回滚 C 端 Orin（仅在机器人安全停机/无会话时执行）
```bash
systemctl --user stop tongrobot-controlled-idle-c.service
cp -a ~/.config/systemd/user/tongrobot-controlled-idle-c.service.bak_20261216_dex3 \
      ~/.config/systemd/user/tongrobot-controlled-idle-c.service
systemctl --user daemon-reload
/home/unitree/TongRobot/.venv/bin/python /home/unitree/c_controlled_release_20261211_v4/commissioning/v4_resign_permit.py
systemctl --user start tongrobot-controlled-idle-c.service
```

### 回滚 B 端
```bash
cd /home/hh/workspaces/MVP_DEV/B_edge
BK=backups/backup_20261216_wireless_dex3
cp -a "$BK/docker-compose.bundle.yml" .
rm -rf dev_live_patch client_patch_20261211
cp -a "$BK/dev_live_patch" .
cp -a "$BK/client_patch_20261211" .
docker compose -f docker-compose.bundle.yml -f dev_live_patch/docker-compose.dev-live.override.yml up -d
```
