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

    def reset_pose(self) -> None:
        self.pos = [0.0, 0.0, 0.78]
        self.vel = [0.0, 0.0, 0.0]
        self.yaw = 0.0
        self.gait = 0.0
        self.motion_active = False
        self.arm_ud = 0.0
        self.arm_lr = 0.0
        self.arm_q = [0.0, 0.0, 0.0, 0.0]

    def clear_session(self) -> None:
        self.active_ws = None
        self.session_id = None
        self.connected = False
        self.live = False
        self.motion_active = False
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


async def handle_control(ws) -> None:
    # 单实例互斥：第二个连接收到 busy 后断开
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
    try:
        async for raw in ws:
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue

            mtype = msg.get("type")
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
                continue

            sid = msg.get("session_id", "")
            if mtype == "connect":
                state.session_id = sid
                state.mode = msg.get("mode", "teleop")
                state.backend = msg.get("backend", "sim")
                state.latched = False
                state.connected = True
                state.live = False
                state.last_hb_at = time.monotonic()
                state.last_teleop_at = time.monotonic()
                if state.backend == "sim" and msg.get("reset_sim", True):
                    state.reset_pose()
                    await send_event(ws, sid, "harness_state", {"enabled": True, "pelvis_z": state.pos[2]})

                if state.mode == "observe":
                    state.live = True
                    await send_event(ws, sid, "connected", {"mode": state.mode, "backend": state.backend})
                    continue

                await send_event(ws, sid, "session_started", {"mode": state.mode, "backend": state.backend})

                async def warmup(target_sid: str) -> None:
                    await asyncio.sleep(1.5)
                    if state.session_id == target_sid and not state.latched:
                        state.live = True
                        await send_event(ws, target_sid, "policy_live", {"mode": state.mode})

                if warmup_task:
                    warmup_task.cancel()
                warmup_task = asyncio.create_task(warmup(sid))
                continue

            if not state.session_id or sid != state.session_id:
                continue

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
            elif mtype == "teleop":
                if not state.live or state.latched:
                    continue
                state.last_teleop_at = time.monotonic()
                state.cmd_mode = int(msg.get("mode", 0))
                state.cmd_movement = list(msg.get("movement", [0.0, 0.0, 0.0]))
                state.cmd_facing = list(msg.get("facing", [1.0, 0.0, 0.0]))
                state.cmd_speed = max(0.0, min(0.8, float(msg.get("speed", 0.0))))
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
                state.harness_enabled = True
                state.vel = [0.0, 0.0, 0.0]
                await send_event(ws, sid, "harness_state", {"enabled": True, "pelvis_z": state.pos[2]})
                await send_event(ws, sid, "session_stopped", {"reason": "a_request"})
                await send_event(ws, sid, "client_exit", {"rc": 0})
            elif mtype == "estop":
                state.latched = True
                state.live = False
                state.motion_active = False
                state.harness_enabled = True
                state.vel = [0.0, 0.0, 0.0]
                await send_event(ws, sid, "harness_state", {"enabled": True, "pelvis_z": state.pos[2]})
                await send_event(ws, sid, "safety_trip", {"detail": msg.get("reason", "user_click")})
                await send_event(ws, sid, "session_stopped", {"reason": "a_estop"})
                await send_event(ws, sid, "client_exit", {"rc": 1})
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
