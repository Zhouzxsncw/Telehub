# A↔B 接口协议 v1.3（= v1.2 全量保留 + 双相机 + 显式放绳）

> **本文件是 v1.2 的增量契约**：[A_B_PROTOCOL_v1.2.md](A_B_PROTOCOL_v1.2.md) 的全部消息、字段、安全契约**继续有效**，本文件只列**新增 / 变更**项。A 端按 v1.2 + 本增量实现即可。
> 参考实现 / 联调桩：`B_edge/src/edge_executor/executor.py`、`B_edge/src/tools/mock_a_web.html`、`B_edge/src/tools/test_v12.py`（17 项契约自测）。
> 架构口径不变：**B 是服务器、只执行与回传；A 发所有 control/motion/harness，并把 B 回传的全部数据用于前端展示。**

---

## 1. 变更一：`/video` 支持双相机（新增第三视角）

- 通道仍为 Binary：`[8B float64 大端 ts] + [裸 JPEG]`，**帧格式不变**。
- 新增查询参数 `cam` 区分相机，**每路各建一个 WS 连接、各 10 Hz**：
  - 第一人称：`ws://<B_IP>:8765/video?session_id=<SID>&cam=camera_4`
  - 第三视角：`ws://<B_IP>:8765/video?session_id=<SID>&cam=camera_third`
- **向后兼容**：省略 `cam` 时默认 `camera_4`，v1.2 的 A 端代码不改仍能收第一人称。
- 同一 `cam` 同时只允许一个连接（第二个被断开）；不同 `cam` 互不影响。
- A 前端开两个 `<img>`/解码器，按 `cam` 分流到"第一人称窗"和"第三视角窗"。

## 2. 变更二：显式放绳（`harness` 消息回归）

v1.2 曾把挂绳内部化（policy_live 自动放绳）。**v1.3 取消自动放绳**，改由 A 显式控制，便于前端展示绳状态与操作"放绳"步骤。

### 2.1 A→B `harness`（仅 sim）
```json
{ "type": "harness", "session_id": "sess_x", "enabled": false }
```
- `enabled:false` = **放绳**（机器人可自由走）；`enabled:true` = **挂绳**（吊住原地）。
- 属会话内消息，`session_id` 不匹配被丢弃。
- `backend="real"` 时回 `event(harness_sim_only)`，不执行。

### 2.2 B→A `event(harness_state)`
```json
{ "type":"event", "session_id":"sess_x", "event":"harness_state", "ts":...,
  "data": { "enabled": false, "pelvis_z": 0.78 } }
```
- **每次绳状态变化都发**（含 B 自动挂绳），A 据此刷新按钮与"绳: 挂住/已放"显示。
- 失败回 `event(harness_failed){detail}`。

### 2.3 B 自动挂绳时机（安全兜底，A 无需处理但会收到 harness_state）
- `connect`(reset_sim) / `reset` / `stop` / `estop` / 心跳超时 / 断链 → **自动挂绳 True**。
- **放绳只由 A 发 `harness{enabled:false}` 触发**，B 不再自动放绳。

### 2.4 推荐操作时序（A 前端）
```
connect → session_started → policy_live      # 此时绳=挂住，机器人吊住站立
A→B harness{enabled:false}                    # 放绳步骤（前端按钮）
B→A harness_state{enabled:false}
（原地站 ~1.5s 稳）→ teleop 行走                # 放绳后先站稳再走，避免速度冲击跳闸
A→B stop / estop                              # B 自动挂绳回收 → harness_state{enabled:true}
```

## 3. 变更三：`status` 增加绳状态字段

```json
{ "type":"status", "session":{...}, "latched":false, "bridge_host":"127.0.0.1",
  "harness_enabled": true, "available_clips":[] }
```
- `harness_enabled`：当前绳状态（`true` 挂住 / `false` 已放 / `null` 未知），供 A 前端初始化显示。

## 4. B 全量回传清单（A 前端展示用）

| 数据 | 通道/消息 | 频率 | 前端用途 |
|---|---|---|---|
| 29/17 关节 `q/dq` | `/control` `state.arms` | 20 Hz | 关节仪表盘/Three.js |
| 基座位姿 `base.pos/vel`（sim 真值） | `/control` `state.base` | 20 Hz | 位移/转向渲染 |
| IMU `imu.quat[w,x,y,z]/omega` | `/control` `state.imu` | 20 Hz | 姿态渲染 |
| 第一人称 JPEG | `/video?cam=camera_4` | 10 Hz | 第一人称窗 |
| 第三视角 JPEG | `/video?cam=camera_third` | 10 Hz | 第三视角窗 |
| 绳状态 | `event(harness_state)` / `status.harness_enabled` | 事件 | 放绳按钮/绳标签 |
| RTT | `heartbeat_ack`(seq/a_ts/b_ts) | 应答 | 延迟显示 |
| 会话/就绪/安全/回放 | `event`(session_started/policy_live/safety_trip/motion_*/session_stopped/client_exit…) | 事件 | 状态与告警 |
| 会话/锁存/可用片段 | `status` | 应答 | 控制面板 |

## 5. 不变项（重申 v1.2 红线）

- 心跳 ≥5 Hz、断 1 s 锁存；teleop 断流 1 s 回零（不锁存）；倾斜/estop 锁存；新 `session_id` connect 解锁。
- `stop` 正常结束**不锁存**；`estop` 锁存。
- `motion` 互锁（站立+live+无任务）与首尾 `blend_sec` 平滑；无资产回 `motion_rejected(clip_not_found)`。
- 单帧 `/control` ≤256 KB；TRT 构建期心跳不阻塞。