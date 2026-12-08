# TeleHub A ↔ B 协议增量规范 v2.0（BYOC 验签 + VLA 热切换 + 日志流）

> **版本**：v2.0（100% 向下兼容 `docs/A_B_PROTOCOL_v1.5.md`）  
> **通信端点**：`ws://<EDGE_B_HOST>:8765/control`（控制与验签通道）、`ws://<EDGE_B_HOST>:8765/video`（二进制视频流）  
> **配套 SDK**：`sdk/tongrobot_vla_sdk.py`

---

## 1. 设计原则与安全隔离红线

1. **沙盒无外网隔离**：B 端拉起用户自定义策略容器时，必须强制 `--network=none`（严禁容器访问外网或真机 Orin `192.168.123.x` 网段）。容器仅通过宿主机挂载的本地 Unix Socket / 共享内存与 B 端 **Safety Proxy** 通信。
2. **四要素解耦**：B 端预置标准基础镜像（见 §2），不接受用户上传完整 Docker 镜像；用户仅上传代码+权重 `.zip` 与可选环境场景 `.zip`（启动时 B 端强制 `<include>` 平台锁定机器人本体 MJCF）。
3. **快慢双频异步保平衡**：`vla_with_sonic` 模式下，底层 SONIC WBC 以 ≥50 Hz 常驻运行；上层 VLA 容器以 5~30 Hz 异步输出 `motion_token[64] + left_hand_joints[7] + right_hand_joints[7]`。若 VLA 超过 **500 ms** 无新输出或进程崩溃，SONIC 必须自动保持最后有效安全姿态原地站稳，绝不断力矩摔机，并上报 `vla_timeout` / `vla_exit`。
4. **最高优先级人工接管**：VLA 运行期间，收到手柄 `RT` 强行推杆、网页 `switch_control(target="teleop")` 或 `estop`，B 端必须立即剥夺 VLA 输出权。

---

## 2. 平台预置基础镜像（B 端需提前 pull/build）

| `image_id` | 适用场景 | 预装环境 |
| :--- | :--- | :--- |
| `tongrobot/base:py310-torch2.4-cu121` | PyTorch / Safetensors VLA（如 GR00T、OpenVLA、Diffusion Policy） | Python 3.10 + PyTorch 2.4 + CUDA 12.1 + safetensors + transformers + numpy |
| `tongrobot/base:onnx-trt` | 高频 ONNX / TensorRT WBC 或轻量 VLA | Python 3.10 + onnxruntime-gpu + TensorRT + numpy |
| `tongrobot/base:groot-sonic-v1.1` | 基于 GR00T-WholeBodyControl 二开 | GR00T-WBC 运行时 + SONIC 接口库 |

---

## 3. 新增报文定义（在 `/control` 通道增量扩展）

### 3.1 `validate` 冒烟验签请求（A → B）

用户上传策略包后，A 端建立 `/control` 连接并发送：

```json
{
  "type": "validate",
  "job_id": "val_20261208_abc123",
  "robot_model": "g1_dex3",
  "image_id": "tongrobot/base:py310-torch2.4-cu121",
  "policy_mode": "vla_with_sonic", // vla_with_sonic | custom_wbc | vla_with_custom_wbc
  "code_bundle": {
    "url": "http://10.151.43.59:8000/files/policies/<sha256>.zip",
    "sha256": "<64-hex>",
    "entrypoint": "main:ExampleMyVLAPolicy"
  },
  "scene_bundle": null,
  "steps": 50
}
```

**B 端执行流程**：
1. 推送 `event(asset_downloading)`，下载并校验 `sha256`；
2. 推送 `event(validating)`，在 `--network=none` 容器内实例化 `entrypoint`，调用 `on_init()`、`reset()`，在 headless MuJoCo 中跑满 `steps` 步；
3. 期间持续推送 `log` 报文（见 §3.4）；
4. 严格检查：依赖导入、输出维度（`64 + 7 + 7` 或 WBC 29 轴）、无 `NaN/Inf`、平均单步推理耗时 ≤ 200 ms、MuJoCo 无穿模/发散；
5. 返回最终 `event(validation_report)`：

```json
{
  "type": "event",
  "job_id": "val_20261208_abc123",
  "event": "validation_report",
  "ts": 1796630412.5,
  "data": {
    "passed": true,
    "steps_completed": 50,
    "avg_step_ms": 38.4,
    "p95_step_ms": 51.2,
    "error_stage": null,
    "detail": "50/50 steps passed; action shapes (64, 7, 7) finite; MuJoCo stable."
  }
}
```

### 3.2 `connect` 扩展 `runtime` 字段（A → B）

不传 `runtime` 时与 v1.5 完全一致（纯 SONIC 遥操）；传入 `runtime` 时 B 端在会话初始化阶段同步预热用户 VLA 容器（处于待命态，初始控制权仍归 `teleop`）：

```json
{
  "type": "connect",
  "session_id": "real_a1b2c3d4",
  "mode": "teleop",
  "backend": "real",
  "host": "192.168.123.164",
  "runtime": {
    "robot_model": "g1_dex3",
    "image_id": "tongrobot/base:py310-torch2.4-cu121",
    "policy_mode": "vla_with_sonic",
    "code_bundle": {
      "url": "http://10.151.43.59:8000/files/policies/<sha256>.zip",
      "sha256": "<64-hex>",
      "entrypoint": "main:ExampleMyVLAPolicy"
    },
    "scene_bundle": null
  }
}
```

### 3.3 `switch_control` 会话内热切换（A → B）

同一活跃会话内，实现「手柄 SONIC 遥操 ↔ VLA 自主抓取」无缝热切换：

```json
{
  "type": "switch_control",
  "session_id": "real_a1b2c3d4",
  "target": "vla",
  "prompt": "pick up the red cup on the table"
}
```

- `target`：`"teleop"` | `"vla"`。
- **切入 `vla` 前置条件**：机器人处于站稳态（底盘线速度/角速度 ≈ 0）且 VLA 容器已预热就绪；切入前 B 端调用 `policy.reset()`。
- **B 端响应事件**：
  - 成功：`event(control_switched)`，`data: { "active": "vla", "prompt": "..." }`
  - 拒绝：`event(control_switch_rejected)`，`data: { "reason": "not_standing" | "vla_not_loaded" | "estop_latched", "detail": "..." }`
  - 异常兜底：`event(vla_timeout)` / `event(vla_exit)`（自动切回 `teleop` 安全站稳并告警）。

### 3.4 `log` 实时容器日志流（B → A）

可用于 `validate` 任务或运行中 `session_id` 的实时控制台日志推送：

```json
{
  "type": "log",
  "session_id": "sim_001",
  "job_id": "val_20261208_abc123",
  "stream": "stdout",
  "ts": 1796630400.12,
  "line": "[VLA] Loaded safetensors weights in 3.2s, inference avg 42ms"
}
```
