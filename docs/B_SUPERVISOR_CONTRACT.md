# B 端系统级守护与仿真服务重启契约（A→B 运维接口）

> **定位**：面向 B 端（4090 PC）常驻守护进程（复用现有 `:5561` Watchdog HTTP 服务），用于在网页端一键拉起或重置 B 端**本地仿真栈**与 **`:8765` 业务服务**（解决仿真栈未启动、残留会话占用 `busy`、仿真急停锁存 `latched` 等问题）。
> **安全边界**：本接口**仅限操作 B 端本机仿真服务，严禁触碰真机 Orin Bridge 或驱动真机电机**。

---

## 1. HTTP 接口定义（监听 `0.0.0.0:5561`）

### 1.1 查询服务状态：`GET /service/status`
无需鉴权（只读健康查询，与现有 `GET /health` 同级）。

**响应（200 OK）**：
```json
{
  "ok": true,
  "edge_executor": true,
  "sim_stack": false,
  "real_active": false,
  "ts": 1796266000.12
}
```
- `edge_executor`：B 端 `:8765` WS 业务服务是否存活；
- `sim_stack`：B 端本地 MuJoCo 仿真栈是否存活；
- `real_active`：当前是否存在活跃真机会话（用于前端展示与安全拦截）。

---

### 1.2 启动 / 重启仿真服务：`POST /service/restart`

**请求头**：
- `Content-Type: application/json`
- `Authorization: Bearer <B_SUPERVISOR_TOKEN>`（若 B 端配置了 `B_SUPERVISOR_TOKEN` 环境变量，则强制校验；未配置时仅允许局域网内网调用）

**请求体**：
```json
{
  "target": "sim_all"
}
```
`target` 仅接受以下 **3 个白名单值**（其它值直接返回 `400`）：

| `target` | B 端执行动作（白名单脚本，严禁执行任意命令） | 适用场景 |
| :--- | :--- | :--- |
| `"sim_stack"` | 启动或重启 B 端本地 MuJoCo 仿真栈（如 `run_sim_demo.sh stack` / 容器内仿真进程） | 仿真栈未起或异常退出 |
| `"edge_executor"` | 重启 B 端 `:8765` 业务服务 | 清理僵尸 WS 会话占用（`busy`）或仿真急停锁存（`latched`） |
| `"sim_all"` | **推荐默认**：依次拉起/重启 `sim_stack` → 重启 `edge_executor` 并等待 `:8765` 端口监听就绪 | 网页端一键恢复可测试状态 |

**响应**：
- **成功（`200 OK`）**：
  ```json
  {
    "ok": true,
    "target": "sim_all",
    "detail": "sim_stack & edge_executor restarted",
    "edge_executor": true,
    "sim_stack": true
  }
  ```
- **真机运行中拒绝（`409 Conflict`）**：
  ```json
  { "ok": false, "code": "REAL_SESSION_ACTIVE", "detail": "真机会话运行中，禁止重启服务" }
  ```
- **冷却中拒绝（`429 Too Many Requests`）**：
  ```json
  { "ok": false, "code": "COOLDOWN", "detail": "重启冷却中，请 10 秒后再试" }
  ```
- **鉴权失败（`401 Unauthorized`）** / **非法目标（`400 Bad Request`）** / **执行失败（`500 Internal Server Error`）**。

---

## 2. 安全红线（B 端必须实现）

1. **绝不碰真机**：`target` 白名单仅含 `sim_stack`、`edge_executor`、`sim_all`；任何情况下不重启真机 Orin Bridge。
2. **真机运行互斥**：检测到当前有活跃 `real` 会话时，必须直接返回 `409 REAL_SESSION_ACTIVE`。
3. **冷却防抖**：同一台 B 机至少 **10 秒**冷却期，防止前端连点导致进程反复拉起。
4. **参数硬编码**：执行命令全部写死在 B 端脚本或配置文件中，禁止拼接请求参数到 shell。

---

## 3. B 端系统级开机自启模板（`systemd`）

将 `:5561` Watchdog + Supervisor 守护服务注册为系统服务，确保开机自启、崩溃自动拉起：

```ini
# /etc/systemd/system/telehub-b-supervisor.service
[Unit]
Description=TeleHub B-side Watchdog & Sim Supervisor (:5561)
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
User=zzx
WorkingDirectory=/home/zzx/B_edge
Environment="B_SUPERVISOR_TOKEN=change-me-in-lan"
ExecStart=/usr/bin/python3 /home/zzx/B_edge/watchdog_server.py --host 0.0.0.0 --port 5561
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

启用并验证：
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now telehub-b-supervisor.service
sudo systemctl status telehub-b-supervisor.service
curl -s http://127.0.0.1:5561/service/status
```
