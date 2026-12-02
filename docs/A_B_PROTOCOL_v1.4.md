# A↔B 接口协议 v1.4（= v1.3 全量保留 + 上肢右肘增量遥操 `arm_teleop`）

> **本文件是 v1.3 的增量契约**：[A_B_PROTOCOL_v1.2.md](A_B_PROTOCOL_v1.2.md) 与 [A_B_PROTOCOL_v1.3.md](A_B_PROTOCOL_v1.3.md) 的全部消息、字段与安全契约**继续有效**，本文件仅定义新增的 **上肢右肘手动遥操（`arm_teleop`）**。  
> **架构口径不变**：浏览器 ↔ 平台 A 透传 v1.4 JSON 给 B；手柄十字键（D-pad ↑↓←→）/ 键盘方向键映射在浏览器端完成，B 端只接收归一化指令并负责关节限位、限速与平滑执行。

---

## 1. 新增 A → B 消息：`arm_teleop`（主控通道 `/control`）

```json
{
  "type": "arm_teleop",
  "session_id": "sess_x",
  "side": "right",
  "elbow_ud": 1.0,
  "elbow_lr": 0.0,
  "speed_scale": 1.0,
  "reset": false
}
```

### 1.1 字段定义

| 字段 | 类型 | 范围 / 默认 | 语义 |
| :--- | :--- | :--- | :--- |
| `type` | string | `"arm_teleop"` | 固定值 |
| `session_id` | string | 必填 | 当前活跃会话 ID，不匹配时 B 直接丢弃 |
| `side` | string | `"right"`（预留 `"left"` \| `"both"`） | 控制侧，当前仅 `"right"` |
| `elbow_ud` | float | `[-1.0, 1.0]`，默认 `0.0` | 右手肘**上下**增量速率：`+1.0` = 向上抬，`-1.0` = 向下放，`0.0` = 保持当前目标角 |
| `elbow_lr` | float | `[-1.0, 1.0]`，默认 `0.0` | 右手肘**左右**增量速率：`+1.0` = 向左摆，`-1.0` = 向右摆，`0.0` = 保持当前目标角 |
| `speed_scale` | float | `(0.0, 1.0]`，默认 `1.0` | 速度倍率（A 端预留，B 端可乘以自身最大角速度） |
| `reset` | bool | 默认 `false` | `true` 时将手臂目标角平滑插值回默认垂放姿态（建议 0.5 s） |

### 1.2 发送频率与手柄/键盘映射（A 端实现，B 不感知）
- **发送频率**：**10 Hz**（与 `teleop` 同周期；仅当 `elbow_ud != 0`、`elbow_lr != 0`、`reset == true`，或刚松开按键补发 1 帧全零停止帧时发送，避免空闲占带宽）。
- **前端映射**：
  - 手柄 **十字键 ↑ / ↓** 或键盘 **↑ / ↓** → `elbow_ud`（`+1` / `-1`）
  - 手柄 **十字键 ← / →** 或键盘 **← / →** → `elbow_lr`（`+1` / `-1`）
  - 无需按住死人开关 RT 即可在站立时微调右肘；窗口失焦 / 切后台时前端立即补发 `elbow_ud: 0, elbow_lr: 0`。

---

## 2. B 端执行与关节映射建议（Unitree G1）

建议 B 端在现有上肢目标关节角基础上按 `dt` 积分更新（与 A 端 WASM 练手手感保持一致）：

| 方向 | 建议驱动关节（G1 29 DoF） | 方向约定（rad） | 建议角速度上限 |
| :--- | :--- | :--- | :--- |
| `elbow_ud`（上下） | `right_elbow_joint` + 联动 `right_shoulder_pitch_joint`（约 0.55×） | 负方向上抬、正方向下放（与 G1 XML `axis="0 1 0"` 一致） | `≤ 1.5 rad/s` |
| `elbow_lr`（左右） | `right_shoulder_yaw_joint` + 联动 `right_shoulder_roll_joint`（约 0.4×） | 正方向向左、负方向向右（与 G1 XML `axis="0 0 1"` 一致） | `≤ 1.5 rad/s` |

> 若 B 端 SONIC 策略使用上肢位姿/关节目标接口，请由 B 端内部做平滑低通滤波或斜坡限速，**严禁直接阶跃赋值**。

---

## 3. 安全边界、互锁与事件（B 端兜底）

1. **前置条件**：仅当 `policy_live == true`、`latched == false`、且 `motion_active == false` 时生效；否则静默忽略或返回 `event(arm_teleop_rejected)`。
2. **与 `motion` 互锁**：上肢轨迹回放（如 `wave`）进行期间，B 端忽略 `arm_teleop`；回放结束后恢复响应。
3. **断流保持**：超过 **0.5 s** 未收到新的 `arm_teleop` 时，将增量速率视为 `0` 并**保持当前手臂目标角**（不触发急停）。
4. **软限位保护**：所有目标关节角必须严格钳位在 G1 关节安全软限位内。
5. **自动复位时机**：
   - `connect(reset_sim=true)` / `reset`：清除手动手臂目标角并回默认姿态；
   - `stop`：平滑插值回默认臂姿后再退出；
   - `estop` / 心跳超时 / `safety_trip`：立即中止并切阻尼（`kp=0, kd=8`）。
6. **`sim` / `real` 边界**：当前联调先在 `backend="sim"` 开放；`backend="real"` 尚未开放时可忽略或回 `event(arm_teleop_sim_only)`。

---

## 4. `status` 可选能力声明（向后兼容）

```json
{
  "type": "status",
  "session": { "...": "..." },
  "latched": false,
  "bridge_host": "127.0.0.1",
  "harness_enabled": true,
  "arm_teleop_supported": true,
  "available_clips": []
}
```
- `arm_teleop_supported`（可选 bool）：供 A 前端判断当前 B 是否已实现 v1.4，缺省不影响联调。

---

## 5. 请 B 端确认项

- [ ] **控制模式**：B 端是否支持在 SONIC `teleop`（行走/站立）并行接收 `arm_teleop` 覆盖右臂关节目标（或需切换至上肢控制模式）？
- [ ] **关节联动与方向**：确认上述 `right_elbow_joint` / `right_shoulder_pitch_joint` / `right_shoulder_yaw_joint` / `right_shoulder_roll_joint` 正负方向与 B 端电机序是否一致（若某轴反向可由 B 端取反或告知 A 端调整）。
- [ ] **是否需要强制挂绳/站立限制**：云仿真中是否允许边走边抬右肘，还是要求原地站立（`mode: 0`）才响应 `arm_teleop`？
