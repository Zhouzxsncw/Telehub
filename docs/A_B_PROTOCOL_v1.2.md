# A↔B 接口协议 v1.2（edge-executor · 交付 B 端联调契约）

> **适用范围**：平台服务器 A（FastAPI 透传代理）↔ 边缘算力节点 B（4090 PC `edge-executor`）。  
> **架构原则**：A 对 `浏览器 ↔ A ↔ B` 实行 **v1.2 协议原样透传**（不做字段重命名），A 仅负责单机租约互斥、在 `backend="real"` 缺省 `host` 时注入 Orin IP、以及浏览器断连时补发 `stop` 兜底。  
> **局域网联调口径**：A 与 B 通过局域网有线互联，B 端监听 `0.0.0.0:8765`（`/control` + `/video`）；A 端通过配置 `EDGE_B_HOST=<B_LAN_IP>`、`EDGE_B_PORT=8765` 主动建连 B。

---

## 0. 传输通道与总契约

### 0.1 双 WebSocket 通道（均监听 B 端 `0.0.0.0:8765`）
1. **主控通道**：`ws://<B_IP>:8765/control`
   - 全部 **UTF-8 JSON 文本帧**，单帧上限 **256 KB**。
   - **会话隔离**：所有会话内消息均携带 `session_id`；B 端收到与当前活跃 `session_id` 不匹配的消息应直接丢弃。
2. **视频通道**：`ws://<B_IP>:8765/video?session_id=<SESSION_ID>`
   - 全部 **Binary 帧**，承载 **10 Hz** 第一人称裸 JPEG（`sim` 为虚拟相机，`real` 为 G1 头部相机）。
   - **二进制帧格式**：
     - `[0..7]`：IEEE 754 `float64` **大端序（Big-Endian, `>d`）**，B 端 Unix 秒级时间戳 `ts`；
     - `[8..N]`：裸 JPEG 字节流（`0xFF 0xD8 ... 0xFF 0xD9`）。
   - **MVP 降级兼容**：若 B 端初期暂未拆分 `/video`，可在 `/control` 内发送 `{"type":"video","session_id":"...","ts":...,"jpeg_b64":"..."}`，但必须限制分辨率 `≤ 640×360`、画质 `60%~70%`、发送队列深度为 `1`（丢旧帧），**严禁积压阻塞心跳**。
3. **单实例互斥**：同一时刻 B 仅服务一个 A；若有第二个连接接入 `/control`，B 发送 `event(busy)` 后主动断开。

### 0.2 时钟与延迟口径
- B 端所有 `ts` 为 Unix 秒（`float`）。A 与 B 不强依赖时钟同步，RTT 统一由 `heartbeat` ↔ `heartbeat_ack` 中的 `a_ts` 计算（`now - a_ts`）。

---

## 1. 消息交互总表

| 方向 | 通道 | `type` | 频率 | 用途 |
| :--- | :--- | :--- | :--- | :--- |
| A → B | `/control` | `connect` | 事件 | 建立会话（指定 `mode` / `backend` / `host` / `reset_sim`） |
| A → B | `/control` | `heartbeat` | **≥ 5 Hz** | 存活证明 + RTT 测算（**建连后立即发，断 1.0 s B 安全停并锁存**） |
| A → B | `/control` | `teleop` | **10 Hz** | SONIC 下肢行走指令（仅 `policy_live` 后生效，断流 1.0 s 回零站立） |
| A → B | `/control` | `motion` | 事件 | 上肢数采轨迹回放（`play` / `cancel`，如 `"wave"`） |
| A → B | `/control` | `reset` | 事件 | 仅 `backend="sim"`：调用 MuJoCo `mj_resetData` 复位机器人位姿 |
| A → B | `/control` | `stop` | 事件 | **正常结束**：平滑减速回零站稳、取消 `motion`、释放控制权（**不置 `latched`**） |
| A → B | `/control` | `estop` | 事件 | **物理急停**：立刻中止一切指令并切阻尼（`kp=0, kd=8`），置 `latched=true` |
| A → B | `/control` | `status` | 按需 | 查询当前会话、锁存状态与可用上肢片段列表 |
| B → A | `/control` | `heartbeat_ack` | 应答 | 原样回带 `seq`、`a_ts` 并附 `b_ts` |
| B → A | `/control` | `state` | **20 Hz** | 29/17 关节 `q/dq` + `base.pos/vel` + `imu.quat/omega` |
| B → A | `/control` | `event` | 事件 | 生命周期 / `policy_live` / 动作回放 / 安全跳闸 / 错误通知 |
| B → A | `/control` | `status` | 应答 | 回复 `status` 查询 |
| B → A | `/video` | *(Binary)* | **10 Hz** | `[8B float64 BE ts] + [raw JPEG]` |

---

## 2. A → B 消息详情（`/control`）

### 2.1 `connect`
```json
{
  "type": "connect",
  "session_id": "sess_a1b2c3d4",
  "mode": "teleop",
  "backend": "sim",
  "host": "192.168.1.100",
  "reset_sim": true,
  "record": false
}
```
- `mode`：`"observe"`（只看）| `"auto"`（自主站立演示）| `"teleop"`（遥操）。
- `backend`：`"sim"`（B 本机 headless MuJoCo）| `"real"`（C 侧 Orin 真机，此时 `host` 必填，A 会自动兜底填充）。
- `reset_sim`：默认 `true`，仅 `sim` 生效，建连前自动复位仿真。
- 断链或急停锁存（`latched=true`）后，A 会分配新的 `session_id` 重新 `connect` 解锁。

### 2.2 `heartbeat`（5 Hz，建连即发）
```json
{ "type": "heartbeat", "session_id": "sess_a1b2c3d4", "seq": 1, "a_ts": 1795762990.123 }
```

### 2.3 `teleop`（10 Hz，SONIC planner）
```json
{
  "type": "teleop",
  "session_id": "sess_a1b2c3d4",
  "mode": 1,
  "movement": [1.0, 0.0, 0.0],
  "facing": [1.0, 0.0, 0.0],
  "speed": 0.5,
  "height": -1
}
```
- `mode`：`0` = 站立，`1` = 慢走（`0.1–0.8 m/s`，MVP 限速 `≤ 0.8 m/s`），`2` = 走（`0.8–2.5 m/s`）。
- `movement`：移动方向单位向量 `[x前, y左, z上]`；站立时 `[0, 0, 0]`。
- `facing`：朝向单位向量 `[cos(yaw), sin(yaw), 0]`，默认 `[1, 0, 0]`。
- `speed`：速度标量（m/s，`0` 为原地站）；`height`：可选，`-1` 表示默认身高。

### 2.4 `motion`（上肢数采轨迹回放）
```json
{
  "type": "motion",
  "session_id": "sess_a1b2c3d4",
  "action": "play",
  "clip_id": "wave",
  "speed_scale": 1.0,
  "blend_sec": 0.5
}
```
- `action`：`"play"` | `"cancel"`。
- **执行强约束**：
  1. 仅在 `policy_live=true`、机器人停稳站立（`mode=0` 且速度接近 0）、且无其他回放任务时允许执行；否则回 `event(motion_rejected)`。
  2. **首尾平滑插值**：进入回放前必须用 `blend_sec`（默认 `0.5 s`）从当前上肢角平滑插值到轨迹第 0 帧；结束或收到 `cancel` 后同样用 `blend_sec` 平滑插值回默认站立臂姿，严禁阶跃赋值。
  3. **行走互锁**：回放期间下肢保持原地站立，忽略非零 `teleop` 移动指令（前端也会同步互锁）。
  4. **急停优先**：回放期间收到 `estop` 或触发倾斜保护时，立即中止回放并切阻尼。

### 2.5 `reset` / `stop` / `estop` / `status`
```json
{ "type": "reset",  "session_id": "sess_a1b2c3d4" }
{ "type": "stop",   "session_id": "sess_a1b2c3d4" }
{ "type": "estop",  "session_id": "sess_a1b2c3d4", "reason": "user_click" }
{ "type": "status" }
```

---

## 3. B → A 消息详情（`/control`）

### 3.1 `heartbeat_ack`
```json
{
  "type": "heartbeat_ack",
  "session_id": "sess_a1b2c3d4",
  "seq": 1,
  "a_ts": 1795762990.123,
  "b_ts": 1795762990.135
}
```

### 3.2 `state`（20 Hz）
```json
{
  "type": "state",
  "session_id": "sess_a1b2c3d4",
  "ts": 1795762990.9,
  "mode_machine": 4,
  "arms": {
    "g1_full_body":  { "q": [/* 29 floats, rad */], "dq": [/* 29 floats, rad/s */] },
    "g1_upper_body": { "q": [/* 17 floats, rad */], "dq": [/* 17 floats, rad/s */] }
  },
  "base": { "pos": [0.0, 0.0, 0.78], "vel": [0.0, 0.0, 0.0] },
  "imu":  { "quat": [1.0, 0.0, 0.0, 0.0], "omega": [0.0, 0.0, 0.0], "ts": 1795762990.9 }
}
```
- **关节序**：Unitree G1 SDK 电机序（rad / rad/s）。
- **`imu.quat` 顺序**：统一约定为 **`[w, x, y, z]`**（前端按 `THREE.Quaternion(x, y, z, w)` 构造）。
- **`sim` 位姿真值**：`backend="sim"` 时，B 必须从 MuJoCo `qpos` 填充真实变化的 `base.pos` 与 `imu.quat`，供前端 Three.js 60 Hz 插值渲染位移与转向。

### 3.3 `status`
```json
{
  "type": "status",
  "session": {
    "session_id": "sess_a1b2c3d4",
    "mode": "teleop",
    "backend": "sim",
    "live": true,
    "motion_active": false
  },
  "latched": false,
  "bridge_host": "127.0.0.1",
  "available_clips": ["wave"]
}
```

### 3.4 `event`
统一结构：`{"type":"event","session_id":"...","event":"<name>","ts":...,"data":{...}}`

| `event` | `data` 字段 | 触发时机 |
| :--- | :--- | :--- |
| `connected` | `mode`, `backend` | `observe` 模式连接成功 |
| `session_started` | `mode`, `backend` | 客户端子进程已启动（策略预热 / TRT 构建中，尚未就绪） |
| `policy_live` | `mode` | **策略就绪，`teleop` 与 `motion` 自此生效** |
| `sim_reset_done` | `{}` | 仿真复位完成 |
| `motion_started` | `clip_id`, `duration_sec` | 上肢轨迹开始回放 |
| `motion_done` | `clip_id`, `status` (`"completed"` \| `"canceled"`) | 上肢回放正常结束或被取消 |
| `motion_rejected` | `clip_id`, `reason` (`"not_standing"` \| `"busy"` \| `"clip_not_found"` \| `"not_live"`) | 拒绝触发回放 |
| `safety_trip` | `detail` | 安全跳闸（倾斜越限 / 关节超限 / `estop`），随后发 `client_exit` |
| `session_stopped` | `reason` (`"a_request"` \| `"a_estop"` \| `"a_heartbeat_timeout"` \| `"a_link_lost"`) | 会话停止通知 |
| `client_exit` | `rc` | 客户端进程退出 |
| `busy` / `session_exists` / `bad_mode` / `bad_backend` / `need_host` / `bad_message` | `detail` | 互斥或参数校验失败 |

---

## 4. 安全契约（B 端兜底红线）

1. **TRT 构建期严禁阻塞心跳**：首次 `teleop` 构建 TensorRT 引擎可能耗时数分钟，必须在独立子进程中执行，确保 `/control` 主线程持续正常收发 `heartbeat` / `heartbeat_ack`。
2. **1.0 s 心跳超时与断链**：心跳中断 `> 1.0 s` 或 WS 断链 → 立即停止客户端、切阻尼（`kp=0, kd=8`）、置 `latched=true`，发 `session_stopped(a_heartbeat_timeout | a_link_lost)` + `client_exit`。
3. **1.0 s `teleop` 断流回零**：连续 `> 1.0 s` 未收到 `teleop` → 自动回零站立（不锁存）。
4. **倾斜保护**：倾斜越限（`gravity_z > -0.5`）→ 立刻急停、中止 `motion`、发 `safety_trip` + `client_exit`。
5. **自动清理控制权**：任何正常或异常退出时，B 端必须主动释放 TongRobot 桥上的残留控制 lease。

---

## 5. 标准联调时序

```text
# 1. 建连与 TRT 预热（心跳立即开始，不可等 policy_live）
A→B  {"type":"connect","session_id":"s1","mode":"teleop","backend":"sim","reset_sim":true}
A→B  {"type":"heartbeat","session_id":"s1","seq":1,"a_ts":1795762990.12}   # @5Hz
B→A  {"type":"heartbeat_ack","session_id":"s1","seq":1,"a_ts":1795762990.12,"b_ts":1795762990.13}
B→A  {"type":"event","session_id":"s1","event":"session_started","ts":...,"data":{"mode":"teleop","backend":"sim"}}
B→A  {"type":"event","session_id":"s1","event":"policy_live","ts":...,"data":{"mode":"teleop"}}

# 2. 行走与停稳（@10Hz）
A→B  {"type":"teleop","session_id":"s1","mode":1,"movement":[1,0,0],"facing":[1,0,0],"speed":0.5}
A→B  {"type":"teleop","session_id":"s1","mode":0,"movement":[0,0,0],"facing":[1,0,0],"speed":0}

# 3. 停稳后挥手（0.5s 平滑插值，期间互锁行走）
A→B  {"type":"motion","session_id":"s1","action":"play","clip_id":"wave","blend_sec":0.5}
B→A  {"type":"event","session_id":"s1","event":"motion_started","ts":...,"data":{"clip_id":"wave","duration_sec":2.5}}
B→A  {"type":"event","session_id":"s1","event":"motion_done","ts":...,"data":{"clip_id":"wave","status":"completed"}}

# 4. 仿真复位 / 正常退出 / 物理急停
A→B  {"type":"reset","session_id":"s1"}   → B→A event(sim_reset_done)
A→B  {"type":"stop","session_id":"s1"}    → B→A event(session_stopped, reason="a_request") + event(client_exit, rc=0)
A→B  {"type":"estop","session_id":"s1","reason":"user_click"}
                                          → B→A event(safety_trip) + event(session_stopped, reason="a_estop") + latched=true
```

---

## 6. 请 B 端联调前确认的 5 项清单

- [ ] **29 关节名称与顺序表**：请提供 `g1_full_body.q[29]` 与 `g1_upper_body.q[17]` 对应的关节名数组，以便前端 Three.js / MuJoCo 精确映射。
- [ ] **四元数顺序**：确认 `imu.quat` 统一输出 **`[w, x, y, z]`**（非 `[x, y, z, w]`）。
- [ ] **上肢数采资产 `clip_id`**：确认挥手片段命名为 `"wave"`（若还有其他动作请提供列表，并在 `status.available_clips` 返回）。
- [ ] **TRT 构建期心跳**：确认首次 `connect` 编译 TRT 引擎期间，`/control` 可正常在 200ms 内回复 `heartbeat_ack`。
- [ ] **视频通道形式**：确认 12 月 4 日前是否直接启用独立 Binary `/video` 通道，或先用 `/control` 内 JSON `video` 帧降级联调。
