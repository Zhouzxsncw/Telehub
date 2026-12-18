#!/usr/bin/env python3
"""Real-asset end-to-end test for the TeleHub local sandbox (no demo/mock inputs).

Starts telehub_server.py with real G1 + ONNX / GR00T assets, then talks to it
exactly like the /m/sandbox page does (WS hello/manifest/input/state/frame +
HTTP camera/geometry/upload with Origin + Bearer session).

  "$PY" sdk/local_sandbox/e2e_real.py --mode wbc
  HF_HUB_OFFLINE=1 "$PY" sdk/local_sandbox/e2e_real.py --mode vla
  "$PY" sdk/local_sandbox/e2e_real.py --mode all
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import io
import json
import math
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import aiohttp
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
API = "/sandbox/v1"
SERVER = HERE / "telehub_server.py"
G1_ZIP = ROOT / "public/g1-scene/g1-7520214420313a48.zip"
WBC_DIR = ROOT / "public/policies/g1_velocity"
WBC_BINDINGS = HERE / "wbc.yaml"
ROOM_TAR = ROOT / "room_vla_byos_scene.tar.gz"
VLA_DIR = ROOT / "3pkg_dev_live"
SONIC_DIR = Path(os.environ.get("TELEHUB_SONIC_DIR", "/home/zzx/telehub-local-gpu/wbc/.sonic_deps/models/policy/sonic_v1_1"))


class Tee:
    def __init__(self, stream, path):
        self.stream = stream
        self.path = path
        self.file = open(path, "w", encoding="utf-8")

    def write(self, data):
        self.stream.write(data)
        self.file.write(data)

    def flush(self):
        self.stream.flush()
        self.file.flush()

    def close(self):
        self.file.close()


class Check:
    def __init__(self):
        self.failed = 0
    def require(self, cond, name, detail=""):
        if cond:
            print(f"  PASS  {name}" + (f" — {detail}" if detail else ""), flush=True)
        else:
            self.failed += 1
            print(f"  FAIL  {name}" + (f" — {detail}" if detail else ""), flush=True)
            raise AssertionError(name)


def port_open(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def tail(path: Path, lines: int = 25) -> str:
    try:
        text = path.read_text(errors="replace").splitlines()
        return "\n".join(text[-lines:])
    except OSError:
        return "(no log)"


class SandboxClient:
    def __init__(self, http: aiohttp.ClientSession, ws: aiohttp.ClientWebSocketResponse):
        self.http = http
        self.ws = ws
        self.manifest = None
        self.state = {}
        self.errors: list[str] = []
        self.session_id = None
        self.seq = 0
        self._send_lock = asyncio.Lock()
        self._pinger = None
        self._closed = False

    def _observe(self, msg):
        kind = msg.get("type")
        if kind == "manifest":
            self.manifest = msg
            self.session_id = msg["session"]
        elif kind == "state":
            self.state = msg
        elif kind == "error":
            self.errors.append(str(msg.get("message", msg)))

    async def send(self, obj):
        async with self._send_lock:
            await self.ws.send_json(obj)

    async def wait_for(self, kind, pred=None, timeout=30.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            remaining = deadline - time.monotonic()
            try:
                raw = await self.ws.receive(timeout=max(0.05, remaining))
            except asyncio.TimeoutError:
                break
            if raw.type in (
                aiohttp.WSMsgType.CLOSE,
                aiohttp.WSMsgType.CLOSING,
                aiohttp.WSMsgType.CLOSED,
                aiohttp.WSMsgType.ERROR,
            ):
                raise RuntimeError(f"WebSocket closed: {raw.type} {raw.data!r}")
            if raw.type == aiohttp.WSMsgType.TEXT:
                msg = json.loads(raw.data)
            elif raw.type == aiohttp.WSMsgType.BINARY:
                msg = json.loads(raw.data.decode())
            else:
                continue
            self._observe(msg)
            if msg.get("type") == kind and (pred is None or pred(msg)):
                return msg
        raise TimeoutError(f"timeout waiting for {kind}")

    async def wait_state(self, pred, timeout=30.0, ack_at_least=None):
        return await self.wait_for(
            "state",
            lambda m: (ack_at_least is None or m.get("ack", 0) >= ack_at_least) and pred(m),
            timeout,
        )

    async def key(self, code, phase="down", modifiers=None):
        self.seq += 1
        await self.send(
            {
                "type": "input",
                "session": self.session_id,
                "seq": self.seq,
                "device": "keyboard",
                "code": code,
                "phase": phase,
                "modifiers": modifiers or [],
            }
        )
        return self.seq

    async def tap(self, code, modifiers=None):
        await self.key(code, "down", modifiers)
        return await self.key(code, "up", modifiers)

    def start_ping(self):
        async def loop():
            while not self._closed and not self.ws.closed:
                await asyncio.sleep(1.5)
                try:
                    await self.send({"type": "ping", "session": self.session_id})
                except Exception:
                    return

        self._pinger = asyncio.create_task(loop())

    async def close(self):
        self._closed = True
        if self._pinger:
            self._pinger.cancel()
        await self.ws.close()


async def connect_sandbox(http, origin, port, proc, log_path, timeout, label):
    deadline = time.monotonic() + timeout
    attempt = 0
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"server exited rc={proc.returncode}\n{tail(log_path)}")
        try:
            ws = await http.ws_connect(
                f"http://127.0.0.1:{port}{API}/ws",
                headers={"Origin": origin},
                max_msg_size=8 * 1024 * 1024,
            )
        except Exception:
            attempt += 1
            if attempt % 10 == 1:
                left = int(deadline - time.monotonic())
                print(f"  ... {label}: 等待服务监听 127.0.0.1:{port}（剩余 {left}s）", flush=True)
            await asyncio.sleep(1.0)
            continue
        client = SandboxClient(http, ws)
        await client.send({"type": "hello", "version": 1})
        try:
            await client.wait_for("manifest", timeout=20)
        except Exception:
            await ws.close()
            raise
        client.start_ping()
        return client
    raise TimeoutError(f"service not ready on port {port}")


async def fetch_jpeg(http, origin, sid, port, view_id, query=""):
    url = f"http://127.0.0.1:{port}{API}/views/{view_id}{query}"
    async with http.get(url, headers={"Origin": origin, "Authorization": "Bearer " + sid}) as res:
        data = await res.read()
        return res.status, res.headers.get("Content-Type", ""), data


async def fetch_geometry(http, origin, sid, port, revision):
    url = f"http://127.0.0.1:{port}{API}/geometry/{revision}"
    async with http.get(url, headers={"Origin": origin, "Authorization": "Bearer " + sid}) as res:
        text = await res.text()
        return res.status, json.loads(text) if res.status == 200 else text


async def upload_scene(http, origin, sid, port, blob: bytes):
    url = f"http://127.0.0.1:{port}{API}/scenes"
    async with http.post(
        url,
        data=blob,
        headers={"Origin": origin, "Authorization": "Bearer " + sid},
    ) as res:
        text = await res.text()
        return res.status, text


async def verify_render_and_3d(check: Check, client: SandboxClient, http, origin, port):
    sid = client.session_id
    m = client.manifest
    views = m.get("views") or []
    check.require(len(views) > 0, "manifest 有相机视图", str([v.get("label") or v["id"] for v in views]))
    head = next((v for v in views if v.get("label") == "head_camera"), None)
    check.require(head is not None, "存在 head_camera 视图")
    main_view = views[0]["id"]
    main_bytes = b""
    for view in (main_view, head["id"]):
        status, ctype, data = await fetch_jpeg(http, origin, sid, port, view)
        check.require(status == 200 and "image/jpeg" in ctype, f"相机 {view} 返回 JPEG", f"status={status} type={ctype}")
        check.require(data[:2] == b"\xff\xd8", f"相机 {view} JPEG 头正确")
        img = Image.open(io.BytesIO(data))
        img.load()
        check.require(img.width >= 960 and img.height >= 540, f"相机 {view} 分辨率达标", f"{img.width}x{img.height}")
        if view == main_view:
            main_bytes = data
    free_cam = m.get("freeCamera")
    check.require(bool(free_cam), "manifest 含 freeCamera 默认值", str(free_cam))
    status, _, moved = await fetch_jpeg(http, origin, sid, port, main_view, "?az=0&el=-10&dist=2")
    check.require(status == 200 and moved[:2] == b"\xff\xd8", "本地相机自由视角参数可用")
    check.require(moved != main_bytes, "自由视角参数改变渲染画面")
    rev = m["revision"]
    status, geo = await fetch_geometry(http, origin, sid, port, rev)
    check.require(status == 200, "三维几何接口返回 200")
    check.require(len(geo.get("geoms", [])) > 0 and geo.get("nq", 0) > 0,
                  "三维几何含 geoms/nq", f"geoms={len(geo.get('geoms', []))} nq={geo.get('nq')}")
    frame = await client.wait_for("frame", lambda x: x.get("revision") == rev, timeout=20)
    transforms = base64.b64decode(frame["transforms"])
    check.require(len(transforms) == len(geo["geoms"]) * 48,
                  "三维帧 transforms 长度匹配 geoms", f"{len(transforms)}B / {len(geo['geoms'])} geoms")
    check.require(len(frame.get("qpos", [])) == geo["nq"], "三维帧 qpos 长度等于 nq")


def start_server(mode, origin, port, extra_env, log_dir, wbc_dir=WBC_DIR, sonic_dir=SONIC_DIR, spawn=None):
    args = [sys.executable, str(SERVER), "--origin", origin, "--port", str(port)]
    if mode == "wbc":
        args += ["--scene", str(G1_ZIP), "--wbc", str(wbc_dir), "--bindings", str(WBC_BINDINGS)]
    elif mode == "vla":
        args += ["--scene", str(G1_ZIP), "--room", str(ROOM_TAR), "--vla", str(VLA_DIR), "--sonic", str(sonic_dir)]
        if spawn:
            args += ["--spawn", spawn]
    else:
        raise ValueError(mode)
    env = os.environ.copy()
    env.setdefault("MUJOCO_GL", "egl")
    env.update(extra_env)
    log_path = Path(log_dir) / f"telehub_e2e_{mode}_{port}.log"
    log = open(log_path, "w")
    proc = subprocess.Popen(args, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, env=env)
    return proc, log, log_path, args


def stop_server(proc, log):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
    log.close()


async def run_wbc(origin, port, log_dir, skip_room, wbc_dir=WBC_DIR):
    check = Check()
    wbc_dir = Path(wbc_dir).resolve()
    print(f"[WBC] 真实 G1 + ONNX：{wbc_dir}", flush=True)
    for path in (G1_ZIP, wbc_dir / "policy.onnx", wbc_dir / "deploy.yaml", WBC_BINDINGS):
        check.require(path.exists(), f"资产存在 {path}")
    if port_open(port):
        raise RuntimeError(f"端口 {port} 已被占用，先停掉占用进程或改 --wbc-port")
    proc, log, log_path, cmd = start_server("wbc", origin, port, {"HF_HUB_OFFLINE": "1"}, log_dir, wbc_dir)
    print("  服务命令:", " ".join(cmd), flush=True)
    print(f"  服务日志: {log_path}", flush=True)
    client = None
    try:
        timeout = aiohttp.ClientTimeout(total=None, sock_connect=10, sock_read=300)
        async with aiohttp.ClientSession(timeout=timeout) as http:
            client = await connect_sandbox(http, origin, port, proc, log_path, 90, "WBC 加载")
            check.require(client.manifest.get("upload") is True, "manifest.upload=true")
            codes = {b["code"] for b in client.manifest.get("bindings", [])}
            check.require({"KeyP", "KeyX", "KeyW", "KeyA", "KeyD", "KeyR"} <= codes,
                          "manifest 键位来自 wbc.yaml", str(sorted(codes)))
            await client.wait_state(lambda m: "WBC" in str(m.get("model", "")), timeout=20)
            check.require("WBC" in str(client.state.get("model", "")), "真实 WBC 模型已加载",
                          str(client.state.get("model")))
            check.require(client.state.get("running") is False, "初始状态为暂停")
            await verify_render_and_3d(check, client, http, origin, port)

            seq = await client.tap("KeyP")
            state = await client.wait_state(lambda m: m.get("running") is True, timeout=20, ack_at_least=seq)
            check.require(state["running"] is True, "P 启动策略")
            state = await client.wait_state(
                lambda m: m.get("steps", 0) > 0 and m.get("inferMs") is not None, timeout=30
            )
            check.require(state.get("inferMs") is not None, "ONNX 推理产出耗时",
                          f"{state.get('inferMs')} ms / steps={state.get('steps')}")
            steps0 = state["steps"]

            await client.key("KeyW", "down")
            state = await client.wait_state(lambda m: m.get("steps", 0) >= steps0 + 10, timeout=30)
            await client.key("KeyW", "up")
            check.require(state["steps"] >= steps0 + 10, "按住 W 前进时步数持续增长",
                          f"{steps0} -> {state['steps']}")

            seq = await client.tap("KeyX")
            await client.wait_state(lambda m: m.get("running") is False, timeout=20, ack_at_least=seq)
            check.require(client.state["running"] is False, "X 暂停")

            if not skip_room:
                check.require(ROOM_TAR.exists(), "真实房间包存在", str(ROOM_TAR.relative_to(ROOT)))
                old_rev = client.manifest["revision"]
                status, text = await upload_scene(http, origin, client.session_id, port, ROOM_TAR.read_bytes())
                check.require(status == 200, "上传真实 room 场景成功", f"status={status} body={text[:120]}")
                new_rev = json.loads(text)["scene"]
                check.require(new_rev != old_rev, "上传后 revision 变化")
                manifest = await client.wait_for(
                    "manifest", lambda m: m.get("revision") != old_rev, timeout=60
                )
                check.require(manifest["revision"] == new_rev, "manifest 更新到新场景")
                await verify_render_and_3d(check, client, http, origin, port)

                seq = await client.tap("KeyP")
                await client.wait_state(lambda m: m.get("running") is True, timeout=20, ack_at_least=seq)
                state = await client.wait_state(
                    lambda m: m.get("steps", 0) >= 10 and m.get("inferMs") is not None, timeout=40
                )
                check.require(state["steps"] >= 10, "G1+房间组合场景策略继续推理",
                              f"steps={state['steps']} inferMs={state.get('inferMs')}")
                seq = await client.tap("KeyX")
                await client.wait_state(lambda m: m.get("running") is False, timeout=20, ack_at_least=seq)
                check.require(client.state["running"] is False, "组合场景 X 暂停")
            check.require(not client.errors, "服务端无错误消息", str(client.errors))
            await client.close()
            client = None
        print("[WBC] 全部通过", flush=True)
        return 0
    except Exception as exc:
        print(f"[WBC] 失败: {exc}", flush=True)
        print("--- server log tail ---\n" + tail(log_path), flush=True)
        if client:
            try:
                await client.close()
            except Exception:
                pass
        return 1
    finally:
        stop_server(proc, log)


async def run_vla(origin, port, log_dir, vla_timeout, infer_timeout, sonic_dir=SONIC_DIR):
    check = Check()
    sonic_dir = Path(sonic_dir).resolve()
    print(f"[VLA+SONIC] 真实房间 + G1 + GR00T + SONIC：{VLA_DIR}", flush=True)
    for path in (G1_ZIP, ROOM_TAR, VLA_DIR / "code" / "manifest.yaml", VLA_DIR / "models",
                 HERE / "vla.yaml", sonic_dir / "model_decoder.onnx", sonic_dir / "model_encoder.onnx"):
        check.require(path.exists(), f"资产存在 {path}")
    if port_open(port):
        raise RuntimeError(f"端口 {port} 已被占用，先停掉占用进程或改 --vla-port")
    spawn = "1.20,1.12,90"
    proc, log, log_path, cmd = start_server(
        "vla", origin, port, {"HF_HUB_OFFLINE": "1"}, log_dir, sonic_dir=sonic_dir, spawn=spawn
    )
    print("  服务命令:", " ".join(cmd), flush=True)
    print(f"  服务日志: {log_path}", flush=True)
    print("  提示：GR00T 双模型 + SONIC 权重加载约 10-60 秒，请耐心等待。", flush=True)
    client = None
    try:
        timeout = aiohttp.ClientTimeout(total=None, sock_connect=10, sock_read=300)
        async with aiohttp.ClientSession(timeout=timeout) as http:
            client = await connect_sandbox(http, origin, port, proc, log_path, vla_timeout, "GR00T+SONIC 加载")
            codes = {b["code"] for b in client.manifest.get("bindings", [])}
            need = {"Digit1", "Digit2", "KeyP", "KeyX", "KeyR", "KeyW", "KeyS", "KeyA", "KeyD", "KeyQ", "KeyE"}
            check.require(need <= codes, "manifest 键位含 VLA/行走/复位", str(sorted(codes)))
            gp = {b["code"] for b in client.manifest.get("bindings", []) if b.get("device") == "gamepad"}
            check.require({"LB+D←", "LB+D→", "Start", "B / Select", "LB+RB+Start"} <= gp,
                          "manifest 含 3pkg 手柄键位", str(sorted(gp)))
            labels = [v.get("label") or v["id"] for v in client.manifest.get("views", [])]
            check.require("head_camera" in labels and "vla_overview_cam" in labels,
                          "真实 room_vla 相机已加载", str(labels))
            await client.wait_state(
                lambda m: "SONIC" in str(m.get("model", "")) and "box" in m and "base" in m, timeout=60
            )
            check.require("GR00T" in str(client.state.get("model", "")), "真实 GR00T+SONIC 已加载",
                          str(client.state.get("model")))
            await verify_render_and_3d(check, client, http, origin, port)
            base0 = list(client.state["base"])
            box0 = list(client.state["box"])
            check.require(abs(base0[0] - 1.20) < 0.08 and abs(base0[1] - 1.12) < 0.08 and base0[2] > 0.6,
                          "SONIC 站立在真实验证位", str(base0))
            check.require(box0[2] > 0.70, "房间巧克力盒已加载", str(box0))

            seq = await client.key("KeyS", "down")
            state = await client.wait_state(
                lambda m: m.get("base") and math.hypot(m["base"][0] - base0[0], m["base"][1] - base0[1]) >= 0.12,
                timeout=8, ack_at_least=seq,
            )
            await client.key("KeyS", "up")
            moved = math.hypot(state["base"][0] - base0[0], state["base"][1] - base0[1])
            check.require(moved >= 0.12, "SONIC 规划器行走（S 后退）", f"位移 {moved:.3f}m, base {base0} -> {state['base']}")
            seq = await client.tap("KeyR")
            state = await client.wait_state(
                lambda m: m.get("steps") == 0 and m.get("tokens") is None and m.get("base")
                and math.hypot(m["base"][0] - base0[0], m["base"][1] - base0[1]) < 0.06,
                timeout=25, ack_at_least=seq,
            )
            check.require(state.get("base") is not None, "Reset 回到验证位", str(state.get("base")))

            seq = await client.tap("Digit1")
            await client.wait_state(
                lambda m: m.get("steps", 0) == 0 and m.get("tokens") is None and "pick" in str(m.get("model", "")),
                timeout=30, ack_at_least=seq,
            )
            check.require("pick" in str(client.state.get("model", "")), "按 1 切到 pick")
            seq = await client.tap("KeyP")
            await client.wait_state(lambda m: m.get("running") is True, timeout=20, ack_at_least=seq)
            state = await client.wait_state(
                lambda m: m.get("steps", 0) >= 1 and m.get("tokens") == [40, 64] and m.get("inferMs") is not None,
                timeout=infer_timeout,
            )
            check.require(state.get("tokens") == [40, 64], "Pick 真实推理返回 Token 40 × 64",
                          f"steps={state['steps']} inferMs={state.get('inferMs')}")
            state = await client.wait_state(
                lambda m: m.get("box") and m["box"][2] >= box0[2] + 0.04, timeout=14
            )
            check.require(state["box"][2] >= box0[2] + 0.04, "抓取闭环：巧克力盒离桌",
                          f"box z {box0[2]} -> {state['box'][2]}")
            seq = await client.tap("KeyX")
            await client.wait_state(lambda m: m.get("running") is False, timeout=20, ack_at_least=seq)
            check.require(client.state["running"] is False, "Pick X 暂停")

            seq = await client.tap("Digit2")
            await client.wait_state(
                lambda m: m.get("steps", 0) == 0 and m.get("tokens") is None and "place" in str(m.get("model", "")),
                timeout=30, ack_at_least=seq,
            )
            check.require("place" in str(client.state.get("model", "")), "按 2 切到 place 且步数清零")
            seq = await client.tap("KeyP")
            await client.wait_state(lambda m: m.get("running") is True, timeout=20, ack_at_least=seq)
            state = await client.wait_state(
                lambda m: m.get("steps", 0) >= 1 and m.get("tokens") == [40, 64] and m.get("inferMs") is not None,
                timeout=infer_timeout,
            )
            check.require(state.get("tokens") == [40, 64], "Place 真实推理返回 Token 40 × 64",
                          f"steps={state['steps']} inferMs={state.get('inferMs')}")
            state = await client.wait_state(
                lambda m: m.get("box") and abs(m["box"][2] - box0[2]) <= 0.03
                and math.hypot(m["box"][0] - box0[0], m["box"][1] - box0[1]) >= 0.05,
                timeout=18,
            )
            disp = math.hypot(state["box"][0] - box0[0], state["box"][1] - box0[1])
            check.require(abs(state["box"][2] - box0[2]) <= 0.03, "放置闭环：巧克力盒落回桌面",
                          f"z={state['box'][2]} (基准 {box0[2]})")
            check.require(disp >= 0.05, "放置闭环：盒子位置变化", f"位移 {disp:.3f}m")
            seq = await client.tap("KeyX")
            await client.wait_state(lambda m: m.get("running") is False, timeout=20, ack_at_least=seq)
            check.require(client.state["running"] is False, "Place X 暂停")

            async def pad_snapshot(buttons_idx, axes):
                arr = [0.0] * 16
                for idx in buttons_idx:
                    arr[idx] = 1.0
                client.seq += 1
                await client.send({"type": "input", "session": client.session_id, "seq": client.seq,
                                   "device": "gamepad", "buttons": arr, "axes": axes})
                return client.seq

            seq = await pad_snapshot([], [0.0, 0.0, 0.0, 0.0])
            await client.wait_state(lambda m: m.get("ack", 0) >= seq, timeout=10)
            base_before_pad = list(client.state["base"])
            seq = await pad_snapshot([4], [0.0, 0.8, 0.0, 0.0])  # LB + 左摇杆后拉
            state = await client.wait_state(
                lambda m: m.get("base") and math.hypot(m["base"][0] - base_before_pad[0],
                                                       m["base"][1] - base_before_pad[1]) >= 0.05,
                timeout=8, ack_at_least=seq,
            )
            check.require(state.get("base") is not None, "手柄 LB+左摇杆后退行走",
                          f"位移 {math.hypot(state['base'][0]-base_before_pad[0], state['base'][1]-base_before_pad[1]):.3f}m")
            seq = await pad_snapshot([], [0.0, 0.0, 0.0, 0.0])
            await client.wait_state(lambda m: m.get("ack", 0) >= seq, timeout=10)
            seq = await pad_snapshot([4, 14], [0.0, 0.0, 0.0, 0.0])  # LB + D← 一键 Pick
            state = await client.wait_state(
                lambda m: m.get("running") is True and "pick" in str(m.get("model", "")),
                timeout=15, ack_at_least=seq,
            )
            check.require(state.get("running") is True, "手柄 LB+D← 一键触发 Pick")
            seq = await pad_snapshot([1], [0.0, 0.0, 0.0, 0.0])  # B 冻结/暂停
            state = await client.wait_state(lambda m: m.get("running") is False, timeout=15, ack_at_least=seq)
            check.require(state.get("running") is False, "手柄 B 暂停/冻结")
            seq = await pad_snapshot([4, 5, 9], [0.0, 0.0, 0.0, 0.0])  # LB+RB+Start 复位
            state = await client.wait_state(
                lambda m: m.get("steps") == 0 and m.get("tokens") is None and m.get("base")
                and math.hypot(m["base"][0] - base0[0], m["base"][1] - base0[1]) < 0.08,
                timeout=25, ack_at_least=seq,
            )
            check.require(state.get("base") is not None, "手柄 LB+RB+Start 复位场景", str(state.get("base")))
            await pad_snapshot([], [0.0, 0.0, 0.0, 0.0])
            check.require(not client.errors, "服务端无错误消息", str(client.errors))
            await client.close()
            client = None
        print("[VLA+SONIC] 全部通过", flush=True)
        return 0
    except Exception as exc:
        print(f"[VLA+SONIC] 失败: {exc}", flush=True)
        print("--- server log tail ---\n" + tail(log_path), flush=True)
        if client:
            try:
                await client.close()
            except Exception:
                pass
        return 1
    finally:
        stop_server(proc, log)


async def main_async(args):
    log_dir = Path(args.log_dir) if args.log_dir else Path(tempfile.gettempdir())
    log_dir.mkdir(parents=True, exist_ok=True)
    rc = 0
    if args.mode in ("wbc", "all"):
        transcript = log_dir / f"e2e_wbc_{args.wbc_port}.transcript.log"
        tee = Tee(sys.stdout, transcript)
        print(f"[transcript] {transcript}", flush=True)
        sys.stdout = tee
        try:
            rc |= await run_wbc(args.origin, args.wbc_port, log_dir, args.skip_room, args.wbc_dir)
        finally:
            sys.stdout = tee.stream
            tee.close()
    if args.mode in ("vla", "all"):
        transcript = log_dir / f"e2e_vla_{args.vla_port}.transcript.log"
        tee = Tee(sys.stdout, transcript)
        print(f"[transcript] {transcript}", flush=True)
        sys.stdout = tee
        try:
            rc |= await run_vla(args.origin, args.vla_port, log_dir, args.vla_timeout, args.infer_timeout, args.sonic_dir)
        finally:
            sys.stdout = tee.stream
            tee.close()
    return rc


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--mode", choices=["wbc", "vla", "all"], default="all")
    ap.add_argument("--origin", default="http://10.151.43.59:3000", help="浏览器页面 Origin")
    ap.add_argument("--wbc-port", type=int, default=15561)
    ap.add_argument("--wbc-dir", default=str(WBC_DIR), help="WBC 目录（含 policy.onnx 和 deploy.yaml）")
    ap.add_argument("--vla-port", type=int, default=15562)
    ap.add_argument("--sonic-dir", default=str(SONIC_DIR), help="SONIC v1.1 模型目录")
    ap.add_argument("--vla-timeout", type=float, default=900, help="等待 GR00T 权重加载的秒数")
    ap.add_argument("--infer-timeout", type=float, default=180, help="等待单次 VLA 推理结果的秒数")
    ap.add_argument("--skip-room", action="store_true", help="WBC 不测房间场景上传")
    ap.add_argument("--log-dir", default="")
    args = ap.parse_args()
    rc = asyncio.run(main_async(args))
    print(f"\n结果：{'全部通过' if rc == 0 else '存在失败'}（log 目录 {args.log_dir or tempfile.gettempdir()}）", flush=True)
    sys.exit(rc)


if __name__ == "__main__":
    main()
