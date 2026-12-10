# TeleHub 启动命令手册

> 本文档随平台启动方式变化持续维护。TeleHub 核心平台只需启动 **1 + 2（后端 + 前端）**；**3（本地 GPU 沙盒）** 为完全可选项，仅在使用「本地沙盒 → 本地 GPU (SONIC + 双 VLA)」时需要。

---

## 一、核心平台（必选，2 条命令）

### 1. 后端 FastAPI（端口 `8000`）
```bash
cd /home/zzx/TeleHub/backend
.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

### 2. 前端 Next.js（端口 `3000`）
```bash
cd /home/zzx/TeleHub
npm run dev
```

启动以上两条后即可访问 `http://localhost:3000`（支持资产广场、本地 WASM 沙盒、云端实验室、连接 B 端远程仿真/真机）。

> 生产模式启动前端可改用 `npm run build && npm run start`（开发期 `next dev` 运行时请勿并行执行 `npm run build`）。

---

## 二、本地 GPU 沙盒（可选）

仅当你需要在本机 GPU 上跑「MuJoCo 仿真 + C++ SONIC v1.1 + 双 VLA（抓取/放置）」时启动。不启动不影响平台其他任何功能。

### 启动顺序（2 条命令）

```bash
# 1. 启动双 VLA 推理服务（抓取 :5552 + 放置 :5551，首次加载约 30~60s）
bash /home/zzx/telehub-local-gpu/start_vla.sh

# 2. 启动 MuJoCo 仿真 + TongRobot Bridge + C++ SONIC + 网页桥接 (:15560)
bash /home/zzx/telehub-local-gpu/restart_all.sh
```

> 若只修改了仿真/编排配置，只需重跑第 2 条（无需重启 VLA 服务）。

### 一键关闭（释放 GPU 显存）

```bash
# 关闭全部本地 GPU 服务（含双 VLA 模型，完全释放显存）
bash /home/zzx/telehub-local-gpu/stop_all.sh

# 仅关闭仿真与 SONIC，保留两个 VLA 模型在显存中热备
bash /home/zzx/telehub-local-gpu/stop_all.sh --keep-vla
```

---

## 三、端口速查

| 端口 | 服务 | 是否必选 | 说明 |
| --- | --- | --- | --- |
| `3000` | Next.js 前端 | 必选 | TeleHub Web UI |
| `8000` | FastAPI 后端 | 必选 | 平台 API、鉴权、资产管理、B 端代理 |
| `15560` | 本地 GPU 网页桥接 | 可选 | `xbox_vla_orchestrator.py`（控制 + 1080p 视频帧） |
| `5552` / `5551` | GR00T Pick / Place VLA | 可选 | 本地抓取 / 放置策略推理服务 |
| `5565` / `15565` | MuJoCo / 联动复位 RPC | 可选 | 仿真物理控制与 `sim_reset.py` 联动复位 |
| `5555` / `5557` / `5559` | TongRobot Bridge | 可选 | 本地仿真相机与状态分发 |
