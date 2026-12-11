"""
Mock B Server (edge-executor v1.2 联调桩，mvp_python_react.md §5.4)
监听 0.0.0.0:8765：
- /control: 完整模拟 connect / 1.5s TRT 预热 / policy_live / 5Hz heartbeat_ack /
            1.0s 心跳超时保护 / 20Hz state (base.pos + imu.quat + 29 关节) /
            10Hz teleop 积分 / motion(wave) 平滑挥手与站立互锁 / reset / stop / estop
- /video:   10Hz 二进制帧 [8字节大端 float64 ts] + [裸 JPEG]
"""

import asyncio
import base64
import hashlib
import json
import math
import os
import struct
import time
from typing import Optional
from urllib.parse import parse_qs, urlparse

import websockets

HOST = os.environ.get("MOCK_B_HOST", "0.0.0.0")
PORT = int(os.environ.get("MOCK_B_PORT", "8765"))
MOCK_DEV_GATEWAY_PORT = int(os.environ.get("MOCK_DEV_GATEWAY_PORT", os.environ.get("MOCK_IDE_PORT", "8770")))
_mock_ide_server_started = False
_mock_dev_containers: dict[str, dict] = {}
if os.environ.get("MOCK_SEED_ORPHAN_CID"):
    _ocid = os.environ["MOCK_SEED_ORPHAN_CID"]
    _mock_dev_containers[_ocid] = {
        "container_id": _ocid,
        "status": "RUNNING",
        "access_token": "orphan-tok",
        "disk_used_mb": 1234,
        "volume_path": f"/data/telehub/workspaces/{_ocid}",
        "freeze_seq": 0,
    }

# 最小合法 1x1 JPEG 字节流（无额外依赖即可运行；若安装 Pillow 可替换为动态画面）
TINY_JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////"
    "////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAA"
    "AAAAAAAAAAAAAP/aAAgBAQABPxA="
)


class MockBState:
    def __init__(self) -> None:
        self.active_ws: Optional[websockets.WebSocketServerProtocol] = None
        self.session_id: Optional[str] = None
        self.mode: str = "teleop"
        self.backend: str = "sim"
        self.live: bool = False
        self.latched: bool = False
        self.connected: bool = False
        self.harness_enabled: bool = True
        self.video_clients: dict[str, websockets.WebSocketServerProtocol] = {}
        self.last_hb_at: float = time.monotonic()
        self.last_teleop_at: float = time.monotonic()

        self.cmd_mode: int = 0
        self.cmd_movement = [0.0, 0.0, 0.0]
        self.cmd_facing = [1.0, 0.0, 0.0]
        self.cmd_speed: float = 0.0

        self.pos = [0.0, 0.0, 0.78]
        self.vel = [0.0, 0.0, 0.0]
        self.yaw: float = 0.0
        self.gait: float = 0.0
        self.harness_enabled = True

        self.motion_active: bool = False
        self.motion_clip: str = "wave"
        self.motion_elapsed: float = 0.0
        self.motion_duration: float = 2.5
        self.motion_blend: float = 0.5
        self.arm_ud: float = 0.0
        self.arm_lr: float = 0.0
        self.last_arm_at: float = 0.0
        self.arm_q = [0.0, 0.0, 0.0, 0.0]  # r_shoulder_pitch, r_shoulder_roll, r_shoulder_yaw, r_elbow

        # v2.0 VLA hot-switch state
        self.vla_loaded: bool = False
        self.vla_runtime: Optional[dict] = None
        self.control_source: str = "teleop"  # "teleop" | "vla"
        self.vla_prompt: str = ""

    def reset_pose(self) -> None:
        self.pos = [0.0, 0.0, 0.78]
        self.vel = [0.0, 0.0, 0.0]
        self.yaw = 0.0
        self.gait = 0.0
        self.motion_active = False
        self.control_source = "teleop"
        self.arm_ud = 0.0
        self.arm_lr = 0.0
        self.arm_q = [0.0, 0.0, 0.0, 0.0]

    def clear_session(self) -> None:
        self.active_ws = None
        self.session_id = None
        self.connected = False
        self.live = False
        self.motion_active = False
        self.vla_loaded = False
        self.vla_runtime = None
        self.control_source = "teleop"
        self.vla_prompt = ""
        self.cmd_mode = 0
        self.cmd_speed = 0.0
        self.vel = [0.0, 0.0, 0.0]


state = MockBState()


async def send_json(ws, obj: dict) -> None:
    try:
        await ws.send(json.dumps(obj))
    except Exception:
        pass


async def send_event(ws, session_id: str, event: str, data: Optional[dict] = None) -> None:
    await send_json(
        ws,
        {
            "type": "event",
            "session_id": session_id,
            "event": event,
            "ts": time.time(),
            "data": data or {},
        },
    )


async def send_log(ws, line: str, *, session_id: Optional[str] = None, job_id: Optional[str] = None, stream: str = "stdout") -> None:
    await send_json(
        ws,
        {
            "type": "log",
            "session_id": session_id,
            "job_id": job_id,
            "stream": stream,
            "ts": time.time(),
            "line": line,
        },
    )


async def run_mock_validation(ws, msg: dict) -> None:
    job_id = str(msg.get("job_id") or "val_mock")
    robot_model = str(msg.get("robot_model") or "g1_dex3")
    image_id = str(msg.get("image_id") or "tongrobot/base:py310-torch2.4-cu121")
    policy_mode = str(msg.get("policy_mode") or "vla_with_sonic")
    bundle = msg.get("code_bundle") or {}
    entrypoint = str(bundle.get("entrypoint") or "main:ExampleMyVLAPolicy")
    steps = int(msg.get("steps") or 50)

    await send_json(ws, {"type": "event", "job_id": job_id, "event": "asset_downloading", "ts": time.time(), "data": {"detail": bundle.get("url", "")}})
    await send_log(ws, f"[Mock-B] Pulling bundle sha256={str(bundle.get('sha256', ''))[:12]}…", job_id=job_id)
    await asyncio.sleep(0.4)

    await send_json(ws, {"type": "event", "job_id": job_id, "event": "validating", "ts": time.time(), "data": {"image_id": image_id}})
    await send_log(ws, f"[Mock-B] Starting container {image_id} (--network=none, robot={robot_model}, mode={policy_mode})", job_id=job_id)
    await send_log(ws, f"[Mock-B] Importing entrypoint `{entrypoint}` & running on_init()…", job_id=job_id)
    await asyncio.sleep(0.4)

    if "fail" in entrypoint.lower():
        await send_log(ws, f"[Mock-B] RuntimeError: Simulated NaN detected in motion_token at step 12", job_id=job_id, stream="stderr")
        await send_json(
            ws,
            {
                "type": "event",
                "job_id": job_id,
                "event": "validation_report",
                "ts": time.time(),
                "data": {
                    "passed": False,
                    "steps_completed": 12,
                    "avg_step_ms": 41.0,
                    "error_stage": "nan_check",
                    "detail": "第 12 步检测到 motion_token 包含 NaN，验签未通过",
                },
            },
        )
        return

    for milestone in (10, 25, steps):
        await asyncio.sleep(0.35)
        await send_log(
            ws,
            f"[Mock-B] Smoke step {min(milestone, steps)}/{steps} OK | shape=(64, 7, 7) | finite=True | step_ms=34.2",
            job_id=job_id,
        )

    await send_json(
        ws,
        {
            "type": "event",
            "job_id": job_id,
            "event": "validation_report",
            "ts": time.time(),
            "data": {
                "passed": True,
                "steps_completed": steps,
                "avg_step_ms": 34.2,
                "p95_step_ms": 48.6,
                "error_stage": None,
                "detail": f"{steps}/{steps} 步冒烟验签通过；动作维度 (64+7+7) 合法、无 NaN、无穿模爆炸。",
            },
        },
    )


async def ensure_mock_ide_server() -> int:
    """模拟 B 端统一单网关 (:8770)，按 /dev-env/<container_id>/* 路由并校验 X-TeleHub-Dev-Token。"""
    global _mock_ide_server_started
    if _mock_ide_server_started:
        return MOCK_DEV_GATEWAY_PORT

    async def handle_http(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            req_line = await asyncio.wait_for(reader.readline(), timeout=5.0)
            if not req_line:
                return
            parts = req_line.decode("utf-8", errors="ignore").strip().split(" ")
            method = parts[0].upper() if len(parts) >= 1 else "GET"
            raw_path = parts[1] if len(parts) >= 2 else "/"

            headers: dict[str, str] = {}
            while True:
                line = await asyncio.wait_for(reader.readline(), timeout=5.0)
                if not line or line == b"\r\n":
                    break
                decoded = line.decode("utf-8", errors="ignore").strip()
                if ":" in decoded:
                    k, v = decoded.split(":", 1)
                    headers[k.strip().lower()] = v.strip()

            # Read request body (supports chunked or content-length for streaming upload E2E verification)
            body_len = 0
            if headers.get("transfer-encoding", "").lower() == "chunked":
                while True:
                    sz_line = await asyncio.wait_for(reader.readline(), timeout=5.0)
                    sz = int(sz_line.strip().split(b";", 1)[0], 16)
                    if sz == 0:
                        await reader.readline()
                        break
                    chunk = await asyncio.wait_for(reader.readexactly(sz), timeout=10.0)
                    body_len += len(chunk)
                    await reader.readline()
            elif "content-length" in headers:
                cl = int(headers["content-length"])
                if cl > 0:
                    data = await asyncio.wait_for(reader.readexactly(cl), timeout=10.0)
                    body_len = len(data)

            # Extract container_id from /dev-env/<cid>/...
            clean_path = raw_path.split("?", 1)[0]
            segs = [s for s in clean_path.split("/") if s]
            cid = segs[1] if len(segs) >= 2 and segs[0] == "dev-env" else None
            info = _mock_dev_containers.get(cid) if cid else None
            token_hdr = headers.get("x-telehub-dev-token", "")

            if cid and (info is None or info.get("status") != "RUNNING"):
                err = b'{"error":"container_not_running"}'
                writer.write(
                    b"HTTP/1.1 502 Bad Gateway\r\nContent-Type: application/json\r\n"
                    + f"Content-Length: {len(err)}\r\nConnection: close\r\n\r\n".encode("ascii")
                    + err
                )
                await writer.drain()
                return

            if cid and info and info.get("access_token") and token_hdr != info["access_token"]:
                err = b'{"error":"invalid_dev_token"}'
                writer.write(
                    b"HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\n"
                    + f"Content-Length: {len(err)}\r\nConnection: close\r\n\r\n".encode("ascii")
                    + err
                )
                await writer.drain()
                return

            if method in ("POST", "PUT"):
                payload = json.dumps({"ok": True, "container_id": cid, "received_bytes": body_len}).encode("utf-8")
                writer.write(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                    + f"Content-Length: {len(payload)}\r\nConnection: close\r\n\r\n".encode("ascii")
                    + payload
                )
                await writer.drain()
                return

            html = f"""<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>TeleHub Mock code-server (:8770 单网关)</title>
<style>
  body {{ margin:0; font-family: ui-monospace, Menlo, monospace; background:#1e1e1e; color:#d4d4d4; padding:20px; }}
  .box {{ border:1px solid #3c3c3c; border-radius:8px; padding:16px; background:#252526; }}
  h2 {{ margin:0 0 8px; color:#4ec9b0; font-size:16px; }}
  code {{ color:#ce9178; }}
  pre {{ background:#111; padding:12px; border-radius:6px; overflow:auto; }}
</style></head>
<body>
  <div class="box">
    <h2>Mock code-server (方案 B 单网关 :8770 联调桩)</h2>
    <p>容器 ID：<code>{cid or "unknown"}</code> · 代理路径：<code>{raw_path}</code></p>
    <p><code>X-TeleHub-Dev-Token</code> 校验通过（容器内 <code>--auth none</code> 零弹窗免登）。</p>
    <pre>$ ls -la /workspace
drwxr-xr-x main.py
-rw-r--r-- manifest.yaml
-rw-r--r-- tongrobot_vla_sdk.py
$ python tongrobot_vla_sdk.py
[PASS] 20/20 steps OK | avg: 18.4 ms | p95: 22.1 ms</pre>
  </div>
</body></html>""".encode("utf-8")
            resp = (
                b"HTTP/1.1 200 OK\r\n"
                b"Content-Type: text/html; charset=utf-8\r\n"
                + f"Content-Length: {len(html)}\r\n".encode("ascii")
                + b"Connection: close\r\n\r\n"
                + html
            )
            writer.write(resp)
            await writer.drain()
        except Exception:
            pass
        finally:
            writer.close()

    await asyncio.start_server(handle_http, "127.0.0.1", MOCK_DEV_GATEWAY_PORT)
    _mock_ide_server_started = True
    return MOCK_DEV_GATEWAY_PORT


async def run_mock_dev_rpc(ws, msg: dict) -> None:
    mtype = msg.get("type")
    cid = str(msg.get("container_id") or "dev_mock")
    if mtype == "dev_start":
        gw_port = await ensure_mock_ide_server()
        vol = f"/data/telehub/workspaces/{cid}"
        tok = str(msg.get("access_token") or hashlib.sha256(f"{cid}:{time.time()}".encode()).hexdigest()[:32])
        prev = _mock_dev_containers.get(cid) or {}
        disk_mb = int(prev.get("disk_used_mb", 512))
        _mock_dev_containers[cid] = {
            "container_id": cid,
            "image_id": msg.get("image_id"),
            "robot_model": msg.get("robot_model"),
            "gpu_enabled": bool(msg.get("gpu_enabled")),
            "ide_port": gw_port,
            "route_path": f"/dev-env/{cid}/",
            "access_token": tok,
            "volume_path": vol,
            "disk_used_mb": disk_mb,
            "status": "RUNNING",
            "freeze_seq": int(prev.get("freeze_seq", 0)),
        }
        await send_json(
            ws,
            {
                "type": "event",
                "event": "dev_ready",
                "ts": time.time(),
                "data": {
                    "container_id": cid,
                    "route_path": f"/dev-env/{cid}/",
                    "access_token": tok,
                    "disk_used_mb": disk_mb,
                    "ide_port": gw_port,
                    "volume_path": vol,
                },
            },
        )
    elif mtype == "dev_stop":
        if cid in _mock_dev_containers:
            if msg.get("destroy_volume"):
                _mock_dev_containers.pop(cid, None)
            else:
                _mock_dev_containers[cid]["status"] = "STOPPED"
        await send_json(
            ws,
            {
                "type": "event",
                "event": "dev_stopped",
                "ts": time.time(),
                "data": {"container_id": cid, "destroyed": bool(msg.get("destroy_volume"))},
            },
        )
    elif mtype == "dev_destroy":
        _mock_dev_containers.pop(cid, None)
        await send_json(
            ws,
            {
                "type": "event",
                "event": "dev_destroyed",
                "ts": time.time(),
                "data": {"container_id": cid, "destroyed": True},
            },
        )
    elif mtype == "dev_list":
        items = [
            {
                "container_id": k,
                "status": v.get("status", "RUNNING"),
                "disk_used_mb": int(v.get("disk_used_mb", 0)),
            }
            for k, v in _mock_dev_containers.items()
        ]
        await send_json(
            ws,
            {
                "type": "event",
                "event": "dev_list_resp",
                "ts": time.time(),
                "data": {"containers": items},
            },
        )
    elif mtype == "dev_runtime_probe":
        port = int(msg.get("port") or 6000)
        probe_data: dict[str, Any] = {"healthy": False, "container_id": cid, "detail": "unreachable"}
        # 优先尝试本机直连探测（方便单机联调 telehub_cli.py serve）
        import urllib.request
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2.0) as resp:
                probe_data = json.loads(resp.read().decode("utf-8"))
                probe_data.setdefault("healthy", True)
                probe_data.setdefault("container_id", cid)
        except Exception as exc:
            probe_data = {"healthy": False, "container_id": cid, "detail": f"无法连接容器策略服务 :{port}: {exc}"}
        await send_json(
            ws,
            {
                "type": "event",
                "event": "dev_runtime_probe_resp",
                "ts": time.time(),
                "data": probe_data,
            },
        )
    elif mtype == "dev_freeze":
        info = _mock_dev_containers.setdefault(cid, {"freeze_seq": 0})
        info["freeze_seq"] = int(info.get("freeze_seq", 0)) + 1
        seed = f"{cid}:{msg.get('artifact_name')}:{msg.get('entrypoint')}:{info['freeze_seq']}:{time.time()}"
        sha = hashlib.sha256(seed.encode("utf-8")).hexdigest()
        frozen_img = f"telehub-frozen/{cid}:{sha[:12]}"
        bundle_url = f"http://127.0.0.1:8000/files/policies/{sha}.tar.gz"
        await send_json(
            ws,
            {
                "type": "event",
                "event": "dev_frozen",
                "ts": time.time(),
                "data": {
                    "container_id": cid,
                    "sha256": sha,
                    "frozen_image_id": frozen_img,
                    "bundle_url": bundle_url,
                },
            },
        )


async def handle_control(ws) -> None:
    # Peek first message: allow stateless `validate`, `dev_*` or `status` without competing for `active_ws`
    try:
        first_raw = await ws.recv()
    except websockets.ConnectionClosed:
        return
    try:
        first_msg = json.loads(first_raw)
    except json.JSONDecodeError:
        return

    if first_msg.get("type") == "validate":
        await run_mock_validation(ws, first_msg)
        return

    if first_msg.get("type") in (
        "dev_start",
        "dev_stop",
        "dev_destroy",
        "dev_list",
        "dev_freeze",
        "dev_runtime_probe",
    ):
        await run_mock_dev_rpc(ws, first_msg)
        return

    if first_msg.get("type") == "status":
        await send_json(
            ws,
            {
                "type": "status",
                "session": (
                    {
                        "session_id": state.session_id,
                        "mode": state.mode,
                        "backend": state.backend,
                        "live": state.live,
                        "motion_active": state.motion_active,
                        "control_source": state.control_source,
                    }
                    if state.connected and state.session_id
                    else None
                ),
                "latched": state.latched,
                "bridge_host": "127.0.0.1",
                "harness_enabled": state.harness_enabled if state.backend == "sim" else None,
                "available_clips": ["wave"],
            },
        )
        return

    # 单实例互斥：第二个控制会话连接收到 busy 后断开
    if state.active_ws is not None and state.active_ws != ws:
        await send_event(ws, "", "busy")
        await ws.close(code=4009, reason="busy")
        return

    state.active_ws = ws
    warmup_task: Optional[asyncio.Task] = None

    async def state_publisher() -> None:
        dt = 0.05  # 20 Hz
        while True:
            await asyncio.sleep(dt)
            if not state.connected or not state.session_id:
                continue

            now_m = time.monotonic()
            # 1.0s 心跳超时保护 (§5.4)
            if not state.latched and (now_m - state.last_hb_at) > 1.0:
                state.latched = True
                state.live = False
                state.motion_active = False
                state.harness_enabled = True
                state.vel = [0.0, 0.0, 0.0]
                await send_event(ws, state.session_id, "harness_state", {"enabled": True, "pelvis_z": state.pos[2]})
                await send_event(ws, state.session_id, "session_stopped", {"reason": "a_heartbeat_timeout"})
                await send_event(ws, state.session_id, "client_exit", {"rc": 1})
                continue

            teleop_timed_out = (now_m - state.last_teleop_at) > 1.0
            can_walk = (
                state.live
                and not state.latched
                and not state.motion_active
                and not teleop_timed_out
                and not (state.backend == "sim" and state.harness_enabled)
                and state.cmd_mode > 0
            )

            target_yaw = math.atan2(state.cmd_facing[1], state.cmd_facing[0])
            yaw_diff = (target_yaw - state.yaw + math.pi) % (2 * math.pi) - math.pi
            wz = max(-1.2, min(1.2, yaw_diff * 4.0)) if (state.live and not state.latched) else 0.0
            state.yaw += wz * dt

            want_vx = state.cmd_movement[0] * state.cmd_speed if can_walk else 0.0
            want_vy = state.cmd_movement[1] * state.cmd_speed if can_walk else 0.0
            alpha = min(1.0, dt * 6.0)
            state.vel[0] += (want_vx - state.vel[0]) * alpha
            state.vel[1] += (want_vy - state.vel[1]) * alpha

            c, s = math.cos(state.yaw), math.sin(state.yaw)
            state.pos[0] += (state.vel[0] * c - state.vel[1] * s) * dt
            state.pos[1] += (state.vel[0] * s + state.vel[1] * c) * dt

            half = state.yaw * 0.5
            quat = [math.cos(half), 0.0, 0.0, math.sin(half)]

            q29 = [0.0] * 29
            dq29 = [0.0] * 29
            speed_mag = math.hypot(state.vel[0], state.vel[1])
            if speed_mag > 0.02:
                state.gait += dt * 1.8 * math.pi * 2.0
                amp = min(0.32, speed_mag * 0.45)
                q29[0] = math.sin(state.gait) * amp
                q29[3] = max(0.0, -q29[0]) * 1.1
                q29[6] = math.sin(state.gait + math.pi) * amp
                q29[9] = max(0.0, -q29[6]) * 1.1

            if state.motion_active:
                state.motion_elapsed += dt
                if state.motion_elapsed >= state.motion_duration:
                    state.motion_active = False
                    await send_event(
                        ws,
                        state.session_id,
                        "motion_done",
                        {"clip_id": state.motion_clip, "status": "completed"},
                    )
                else:
                    b = max(0.1, state.motion_blend)
                    blend = min(
                        1.0,
                        state.motion_elapsed / b,
                        (state.motion_duration - state.motion_elapsed) / b,
                    )
                    wave = math.sin(state.motion_elapsed * 5.0) * 0.4
                    q29[22] = -1.4 * blend
                    q29[23] = (-0.55 + wave * 0.5) * blend
                    q29[25] = (0.7 + wave) * blend

            now_s = time.time()
            await send_json(
                ws,
                {
                    "type": "state",
                    "session_id": state.session_id,
                    "ts": now_s,
                    "mode_machine": 4,
                    "arms": {
                        "g1_full_body": {"q": q29, "dq": dq29},
                        "g1_upper_body": {"q": q29[12:], "dq": dq29[12:]},
                    },
                    "base": {"pos": list(state.pos), "vel": list(state.vel)},
                    "imu": {"quat": quat, "omega": [0.0, 0.0, wz], "ts": now_s},
                },
            )

    pub_task = asyncio.create_task(state_publisher())

    async def process_message(msg: dict) -> None:
        nonlocal warmup_task
        mtype = msg.get("type")
        if mtype == "validate":
            await run_mock_validation(ws, msg)
            return
        if mtype == "status":
            await send_json(
                ws,
                {
                    "type": "status",
                    "session": (
                        {
                            "session_id": state.session_id,
                            "mode": state.mode,
                            "backend": state.backend,
                            "live": state.live,
                            "motion_active": state.motion_active,
                            "control_source": state.control_source,
                        }
                        if state.connected and state.session_id
                        else None
                    ),
                    "latched": state.latched,
                    "bridge_host": "127.0.0.1",
                    "harness_enabled": state.harness_enabled if state.backend == "sim" else None,
                    "available_clips": ["wave"],
                },
            )
            return

        sid = msg.get("session_id", "")
        if mtype == "connect":
            state.session_id = sid
            state.mode = msg.get("mode", "teleop")
            state.backend = msg.get("backend", "sim")
            state.latched = False
            state.connected = True
            state.live = False
            state.control_source = "teleop"
            state.vla_runtime = msg.get("runtime") if isinstance(msg.get("runtime"), dict) else None
            state.vla_loaded = state.vla_runtime is not None
            state.vla_prompt = ""
            state.last_hb_at = time.monotonic()
            state.last_teleop_at = time.monotonic()
            if state.backend == "sim" and msg.get("reset_sim", True):
                state.reset_pose()
                await send_event(ws, sid, "harness_state", {"enabled": True, "pelvis_z": state.pos[2]})

            if state.mode == "observe":
                state.live = True
                await send_event(ws, sid, "connected", {"mode": state.mode, "backend": state.backend})
                return

            await send_event(ws, sid, "session_started", {"mode": state.mode, "backend": state.backend})
            if state.vla_loaded and state.vla_runtime:
                ep = (state.vla_runtime.get("code_bundle") or {}).get("entrypoint", "vla")
                await send_log(ws, f"[VLA] Pre-warming container `{state.vla_runtime.get('image_id')}` ({ep})…", session_id=sid)

            async def warmup(target_sid: str) -> None:
                await asyncio.sleep(1.5)
                if state.session_id == target_sid and not state.latched:
                    state.live = True
                    await send_event(
                        ws,
                        target_sid,
                        "policy_live",
                        {"mode": state.mode, "vla_ready": state.vla_loaded, "active_control": "teleop"},
                    )
                    if state.vla_loaded:
                        await send_log(ws, "[VLA] Weights loaded & ready on standby (64+7+7 → SONIC).", session_id=target_sid)

            if warmup_task:
                warmup_task.cancel()
            warmup_task = asyncio.create_task(warmup(sid))
            return

        if not state.session_id or sid != state.session_id:
            return

        if mtype == "heartbeat":
            state.last_hb_at = time.monotonic()
            await send_json(
                ws,
                {
                    "type": "heartbeat_ack",
                    "session_id": sid,
                    "seq": msg.get("seq", 0),
                    "a_ts": msg.get("a_ts", time.time()),
                    "b_ts": time.time(),
                },
            )
        elif mtype == "switch_control":
            target = str(msg.get("target") or "teleop")
            prompt = str(msg.get("prompt") or "").strip()
            if target == "teleop":
                state.control_source = "teleop"
                await send_event(ws, sid, "control_switched", {"active": "teleop", "prompt": ""})
                await send_log(ws, "[SafetyProxy] Switched active control → teleop (SONIC gamepad).", session_id=sid)
            elif target == "vla":
                if state.latched:
                    await send_event(ws, sid, "control_switch_rejected", {"reason": "estop_latched", "detail": "急停锁存中"})
                elif not state.live:
                    await send_event(ws, sid, "control_switch_rejected", {"reason": "not_live", "detail": "策略尚未就绪"})
                elif not state.vla_loaded:
                    await send_event(ws, sid, "control_switch_rejected", {"reason": "vla_not_loaded", "detail": "当前会话未挂载 VLA 策略包"})
                elif math.hypot(state.vel[0], state.vel[1]) > 0.05:
                    await send_event(ws, sid, "control_switch_rejected", {"reason": "not_standing", "detail": "请先松杆让机器人站稳后再切换 VLA"})
                else:
                    state.control_source = "vla"
                    state.vla_prompt = prompt
                    state.cmd_speed = 0.0
                    await send_event(ws, sid, "control_switched", {"active": "vla", "prompt": prompt})
                    await send_log(ws, f"[VLA] reset() OK | Active control → VLA | prompt=\"{prompt}\"", session_id=sid)
        elif mtype == "teleop":
            if not state.live or state.latched:
                return
            state.last_teleop_at = time.monotonic()
            incoming_speed = max(0.0, min(0.8, float(msg.get("speed", 0.0))))
            # 安全红线：VLA 接管期间，用户按住 RT 推杆立即夺回控制权
            if state.control_source == "vla" and incoming_speed > 0.05:
                state.control_source = "teleop"
                await send_event(ws, sid, "control_switched", {"active": "teleop", "reason": "operator_override"})
                await send_log(ws, "[SafetyProxy] Operator RT override detected → revoked VLA control!", session_id=sid, stream="stderr")
            state.cmd_mode = int(msg.get("mode", 0))
            state.cmd_movement = list(msg.get("movement", [0.0, 0.0, 0.0]))
            state.cmd_facing = list(msg.get("facing", [1.0, 0.0, 0.0]))
            state.cmd_speed = incoming_speed
        elif mtype == "motion":
            clip_id = msg.get("clip_id", "wave")
            action = msg.get("action", "play")
            blend_sec = float(msg.get("blend_sec", 0.5))
            if action == "cancel":
                if state.motion_active:
                    state.motion_active = False
                    await send_event(ws, sid, "motion_done", {"clip_id": clip_id, "status": "canceled"})
            elif not state.live:
                await send_event(ws, sid, "motion_rejected", {"clip_id": clip_id, "reason": "not_live"})
            elif state.motion_active:
                await send_event(ws, sid, "motion_rejected", {"clip_id": clip_id, "reason": "busy"})
            elif math.hypot(state.vel[0], state.vel[1]) > 0.05:
                await send_event(ws, sid, "motion_rejected", {"clip_id": clip_id, "reason": "not_standing"})
            elif clip_id != "wave":
                await send_event(ws, sid, "motion_rejected", {"clip_id": clip_id, "reason": "clip_not_found"})
            else:
                state.motion_active = True
                state.motion_clip = clip_id
                state.motion_blend = blend_sec
                state.motion_duration = 2.5
                state.motion_elapsed = 0.0
                await send_event(
                    ws,
                    sid,
                    "motion_started",
                    {"clip_id": clip_id, "duration_sec": state.motion_duration},
                )
        elif mtype == "harness":
            if state.backend != "sim":
                await send_event(ws, sid, "harness_sim_only")
            else:
                state.harness_enabled = bool(msg.get("enabled", True))
                await send_event(
                    ws,
                    sid,
                    "harness_state",
                    {"enabled": state.harness_enabled, "pelvis_z": state.pos[2]},
                )
        elif mtype == "arm_teleop":
            if state.live and not state.latched and not state.motion_active:
                if msg.get("reset"):
                    state.arm_q = [0.0, 0.0, 0.0, 0.0]
                    state.arm_ud = 0.0
                    state.arm_lr = 0.0
                else:
                    state.arm_ud = max(-1.0, min(1.0, float(msg.get("elbow_ud", 0.0))))
                    state.arm_lr = max(-1.0, min(1.0, float(msg.get("elbow_lr", 0.0))))
                    state.last_arm_at = time.monotonic()
        elif mtype == "reset":
            if state.backend == "sim":
                state.reset_pose()
                await send_event(ws, sid, "harness_state", {"enabled": True, "pelvis_z": state.pos[2]})
                await send_event(ws, sid, "sim_reset_done")
        elif mtype == "stop":
            state.live = False
            state.motion_active = False
            state.control_source = "teleop"
            state.harness_enabled = True
            state.vel = [0.0, 0.0, 0.0]
            await send_event(ws, sid, "harness_state", {"enabled": True, "pelvis_z": state.pos[2]})
            await send_event(ws, sid, "session_stopped", {"reason": "a_request"})
            await send_event(ws, sid, "client_exit", {"rc": 0})
        elif mtype == "estop":
            state.latched = True
            state.live = False
            state.motion_active = False
            state.control_source = "teleop"
            state.harness_enabled = True
            state.vel = [0.0, 0.0, 0.0]
            await send_event(ws, sid, "harness_state", {"enabled": True, "pelvis_z": state.pos[2]})
            await send_event(ws, sid, "safety_trip", {"detail": msg.get("reason", "user_click")})
            await send_event(ws, sid, "session_stopped", {"reason": "a_estop"})
            await send_event(ws, sid, "client_exit", {"rc": 1})

    try:
        await process_message(first_msg)
        async for raw in ws:
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            await process_message(msg)
    except websockets.ConnectionClosed:
        pass
    finally:
        pub_task.cancel()
        if warmup_task:
            warmup_task.cancel()
        if state.active_ws == ws:
            state.clear_session()


async def handle_video(ws, cam: str = "camera_4") -> None:
    # 同一 cam 只允许一个连接（v1.3 §1）
    prev = state.video_clients.get(cam)
    if prev is not None and prev != ws:
        await ws.close(code=4009, reason=f"cam {cam} busy")
        return
    state.video_clients[cam] = ws
    try:
        while True:
            hdr = struct.pack(">d", time.time())
            await ws.send(hdr + TINY_JPEG)
            await asyncio.sleep(0.1)  # 10 Hz
    except websockets.ConnectionClosed:
        pass
    finally:
        if state.video_clients.get(cam) == ws:
            state.video_clients.pop(cam, None)


async def router(ws) -> None:
    raw_path = getattr(ws, "path", None) or getattr(getattr(ws, "request", None), "path", "/control")
    parsed = urlparse(raw_path)
    if parsed.path == "/video":
        qs = parse_qs(parsed.query)
        cam = qs.get("cam", ["camera_4"])[0]
        await handle_video(ws, cam)
    elif parsed.path == "/control":
        await handle_control(ws)
    else:
        await ws.close(code=4004, reason="Not found")


async def main() -> None:
    print(f"[mock_b_server] listening on ws://{HOST}:{PORT} (/control + /video)", flush=True)
    async with websockets.serve(router, HOST, PORT, max_size=262144):
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
