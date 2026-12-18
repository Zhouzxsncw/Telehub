"""Run with python telehub_server.py --help. Only connect trusted local clients."""
import argparse
import asyncio
import os
import secrets
import time
from pathlib import Path

import yaml
from aiohttp import web

if not os.environ.get("DISPLAY"):
    os.environ.setdefault("MUJOCO_GL", "egl")
from scene import MB, Scene, load_package, mj
from policies import VlaSonic, WBC

HERE = Path(__file__).resolve().parent
API = "/sandbox/v1"


def load_bindings(file):
    cfg = yaml.safe_load(file.read_text())
    items = cfg.get("bindings", cfg.get("keymap"))
    if isinstance(items, dict):
        items = [dict(code=k, **(v if isinstance(v, dict) else dict(label=v, action=v))) for k, v in items.items()]
    if not items:
        raise ValueError("没有 bindings/keymap，请通过 --bindings 指定本地键位表")
    result = []
    for item in items:
        b = dict(device="keyboard", trigger="down", modifiers=[]) | item
        if (not b.get("code") or not b.get("label") or b["device"] not in ("keyboard", "gamepad")
                or b["trigger"] not in ("down", "up", "hold")):
            raise ValueError(f"无法识别绑定 {item}")
        result.append(b)
    return result


class Sandbox:
    def __init__(self, scene, bindings, policy=None, robot_zip=None):
        self.robot_zip = robot_zip
        self.policy = policy
        self.bindings = bindings
        self.session = None
        self.busy = False
        self.scene = None
        self.replace(scene)

    def replace(self, scene):
        if self.policy:
            self.policy.bind(scene)
        if self.scene:
            self.scene.close()
        self.scene = scene
        self.cameras = {"main": -1}
        for i in range(scene.model.ncam):
            self.cameras[f"cam{i}"] = i
        self.held = {}
        self.pad_buttons = set()
        self.pad_rearm = True
        self.axes = []
        self.axis_actions = set()
        self.state = dict(type="state", running=False, model=self.policy.name if self.policy else "MuJoCo",
                          steps=0, ack=0, event="场景就绪")
        self.changed = True

    def release(self):
        self.held.clear()
        self.axes = []
        self.axis_actions = set()
        self.state["running"] = False
        self.pad_rearm = True

    def _reset_scene(self):
        self.held.clear()
        self.axes = []
        self.axis_actions = set()
        self.state["running"] = False
        mj.mj_resetData(self.scene.model, self.scene.data)
        if self.policy:
            self.policy.bind(self.scene)
        mj.mj_forward(self.scene.model, self.scene.data)
        self.state.update(steps=0, inferMs=None, tokens=None)

    def _start_vla(self, slot, label):
        self.held.clear()
        self.axis_actions = set()
        self.state["running"] = False
        self.policy.set_slot(slot)
        self.state.update(steps=0, inferMs=None, tokens=None, running=True, event=label)
        self.changed = True

    def _apply_gamepad(self, message):
        vals = message.get("buttons") or []
        pressed = {i for i, v in enumerate(vals) if float(v) > 0.5}
        rising = pressed - self.pad_buttons
        self.pad_buttons = pressed
        axes = [float(v) for v in (message.get("axes") or [])]
        if not axes and not pressed:
            self.held.clear()
            self.axis_actions = set()
            self.axes = []
            self.pad_rearm = False
            self.state["event"] = "手柄已断开"
            return
        self.axes = axes
        lb = 4 in pressed
        if self.pad_rearm and not lb:
            self.pad_rearm = False
        lb_ok = lb and not self.pad_rearm

        def stop_motion(label):
            self.held.clear()
            self.axis_actions = set()
            self.state["running"] = False
            self.pad_rearm = True
            self.state["event"] = label

        if 1 in rising or 8 in rising:
            stop_motion("暂停 / 急停 (B)" if 1 in rising else "急停 / 暂停 (Select)")
            return
        if lb and 5 in pressed and 9 in rising:
            self._reset_scene()
            self.pad_rearm = True
            self.state["event"] = "复位场景 (LB+RB+Start)"
            return
        if 9 in rising and not lb:
            self.state["running"] = True
            self.state["event"] = "执行 (Start)"
            return
        if lb_ok and 11 in rising:
            if hasattr(self.policy, "facing_yaw"):
                self.policy.facing_yaw = 0.0
            self.state["event"] = "朝向归零 (LB+R3)"
            return

        def axis(i):
            return axes[i] if i < len(axes) else 0.0

        stick_active = lb_ok and any(abs(axis(i)) > 0.35 for i in (0, 1, 2))
        if lb_ok and 14 in rising and not stick_active and hasattr(self.policy, "set_slot"):
            self._start_vla("pick", "抓取 (LB+D←)")
            return
        if lb_ok and 15 in rising and not stick_active and hasattr(self.policy, "set_slot"):
            self._start_vla("place", "放置 (LB+D→)")
            return

        acts = set()
        if lb_ok:
            if axis(1) < -0.35:
                acts.add("forward")
            elif axis(1) > 0.35:
                acts.add("back")
            if axis(0) < -0.35:
                acts.add("left")
            elif axis(0) > 0.35:
                acts.add("right")
            if axis(2) < -0.35:
                acts.add("turnLeft")
            elif axis(2) > 0.35:
                acts.add("turnRight")
        self.axis_actions = acts
        if acts:
            self.state["event"] = "手柄移动"

    def manifest(self):
        return dict(type="manifest", version=1, session=self.session, scene=self.scene.revision[:10],
                    revision=self.scene.revision, upload=True, gamepad="browser",
                    views=[dict(id=k, label="本地相机" if i == -1 else self.scene.model.camera(i).name or k,
                                format="jpeg") for k, i in self.cameras.items()], bindings=self.bindings,
                    freeCamera=self.scene.free_camera_defaults())

    def apply(self, message):
        if message["device"] == "gamepad" and "buttons" in message:
            self._apply_gamepad(message)
            return
        key = (message["device"], message["code"])
        down = message["phase"] == "down"
        if down:
            if key in self.held or message.get("repeat"):
                return
            binding = next((b for b in self.bindings if (b["device"], b["code"]) == key
                            and set(b["modifiers"]) == set(message.get("modifiers", []))), None)
            if binding:
                self.held[key] = binding
        else:
            binding = self.held.pop(key, None)
        if not binding:
            if down and message["device"] == "keyboard":
                raise ValueError("键位或修饰键未声明")
            return
        action = binding.get("action", binding["code"])
        self.state["event"] = binding["label"] + (" · 按下" if down else " · 松开")
        if down != (binding["trigger"] != "up"):
            return
        if action == "start":
            self.state["running"] = True
        elif action == "stop":
            self.release()
        elif action == "reset":
            self._reset_scene()
        elif action in ("pick", "place") and hasattr(self.policy, "set_slot"):
            self.release()
            self.policy.set_slot(action)
            self.state.update(steps=0, inferMs=None, tokens=None)
            self.changed = True
        elif action not in ("left", "right", "forward", "back", "turnLeft", "turnRight"):
            raise ValueError(f"请在适配器中实现动作 {action}")

    def tick(self):
        held = {b.get("action") for b in self.held.values()} | self.axis_actions
        m, d = self.scene.model, self.scene.data
        if isinstance(self.policy, VlaSonic):
            self.policy.step(self.scene, held, self.state)
            return
        if not self.state["running"]:
            return
        for _ in range(max(1, min(100, round(.02 / m.opt.timestep)))):
            if self.policy:
                self.policy.step(self.scene, held, self.state)
            else:
                if m.nv == 1:
                    d.qvel[0] = -1 if "right" in held else 2 if "left" in held else .5
                mj.mj_step(m, d)

    async def socket(self, request):
        ws = web.WebSocketResponse(max_msg_size=65536)
        await ws.prepare(request)
        if self.session:
            await ws.close(code=4009, message=b"busy")
            return ws
        self.session = secrets.token_hex(24)
        try:
            hello = await ws.receive_json(timeout=5)
            if hello.get("type") != "hello" or hello.get("version") != 1:
                await ws.close(code=4002, message=b"version")
                return ws
            self.state["ack"] = 0
            self.changed = True
            async with asyncio.TaskGroup() as group:
                pump = group.create_task(self.publish(ws))
                try:
                    while not ws.closed:
                        msg = await ws.receive(timeout=7)
                        if msg.type != web.WSMsgType.TEXT:
                            break
                        data = msg.json()
                        if data.get("session") != self.session:
                            continue
                        kind = data["type"]
                        if kind == "ping":
                            await ws.send_json({"type": "pong"})
                        elif kind == "release_all":
                            self.release()
                        elif kind == "input" and data["seq"] > self.state["ack"] and not self.busy:
                            try:
                                self.apply(data)
                                self.state["ack"] = data["seq"]
                            except (KeyError, ValueError, TypeError) as error:
                                self.release()
                                await ws.send_json(dict(type="error", message=str(error)))
                finally:
                    pump.cancel()
        except Exception as error:
            print("会话已结束", repr(error), flush=True)
        finally:
            self.release()
            self.session = None
            await ws.close()
        return ws

    async def publish(self, ws):
        last_state = 0
        while not ws.closed:
            started = time.monotonic()
            if self.changed:
                await ws.send_json(self.manifest())
                self.changed = False
                last_state = 0
            try:
                self.tick()
            except Exception as error:
                self.release()
                await ws.send_json(dict(type="error", message=str(error)))
            if started - last_state >= .1:
                await ws.send_json(self.state)
                last_state = started
            await ws.send_json(self.scene.frame())
            await asyncio.sleep(max(.001, .02 - (time.monotonic()-started)))

    async def upload(self, request):
        if self.busy:
            raise web.HTTPConflict()
        self.busy = True
        self.release()
        session = self.session
        try:
            blob = await request.read()
            candidate = await asyncio.to_thread(lambda: Scene(load_package(bytes(blob), self.robot_zip)))
            if session != self.session:
                raise web.HTTPConflict()
            ack = self.state["ack"]
            self.replace(candidate)
            self.state["ack"] = ack
            return web.json_response({"scene": candidate.revision})
        except web.HTTPException:
            raise
        except Exception as error:
            return web.Response(status=400, text=str(error)[:300])
        finally:
            self.busy = False

    async def geometry(self, request):
        if request.match_info["revision"] != self.scene.revision:
            raise web.HTTPNotFound()
        return web.Response(body=self.scene.assets, content_type="application/json")

    async def camera(self, request):
        key = request.match_info["view"]
        if key not in self.cameras:
            raise web.HTTPNotFound()
        camera = self.cameras[key]
        if camera == -1:
            return web.Response(body=self.scene.free_jpeg(request.query), content_type="image/jpeg")
        return web.Response(body=self.scene.jpeg(camera), content_type="image/jpeg")

    def app(self, origins):
        @web.middleware
        async def authorize(request, handler):
            origin = request.headers.get("Origin")
            if origin not in origins:
                raise web.HTTPForbidden()
            if request.method == "OPTIONS":
                response = web.Response()
            elif request.path != API + "/ws" and (not self.session or
                    request.headers.get("Authorization") != "Bearer " + self.session):
                response = web.Response(status=401)
            else:
                try:
                    response = await handler(request)
                except web.HTTPException as e:
                    response = web.Response(status=e.status, text=e.reason)
            response.headers.update({"Access-Control-Allow-Origin": origin,
                                     "Access-Control-Allow-Methods": "OPTIONS, GET, POST",
                                     "Access-Control-Allow-Headers": "Authorization, Content-Type",
                                     "Access-Control-Allow-Private-Network": "true",
                                     "Cache-Control": "no-store", "Vary": "Origin"})
            return response

        app = web.Application(client_max_size=50*MB+1, middlewares=[authorize])
        app.add_routes([web.get(API+"/ws", self.socket), web.post(API+"/scenes", self.upload),
                        web.get(API+"/geometry/{revision}", self.geometry), web.get(API+"/views/{view}", self.camera)])
        return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=15560)
    parser.add_argument("--origin", action="append", help="Exact TeleHub origin, may repeat")
    parser.add_argument("--bindings", type=Path)
    parser.add_argument("--scene", type=Path, default=HERE/"demo.xml")
    parser.add_argument("--room", type=Path, help="Pure environment package merged with --scene robot zip")
    parser.add_argument("--sonic", type=Path, help="SONIC v1.1 dir (model_decoder/encoder.onnx)")
    parser.add_argument("--planner", type=Path, help="planner_sonic.onnx (default: sibling of --sonic)")
    parser.add_argument("--spawn", default="0,0,0", help="Initial robot pose x,y,yaw_deg for VLA+SONIC")
    parser.add_argument("--hand-kp", type=float, default=5.0, help="Dex3 hand PD stiffness")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--wbc", type=Path, help="Directory with policy.onnx and deploy.yaml")
    group.add_argument("--vla", type=Path, help="Trusted 3pkg workspace with code and models")
    args = parser.parse_args()
    config = args.bindings or (args.wbc/"deploy.yaml" if args.wbc else HERE/("vla.yaml" if args.vla else "deploy.yaml"))
    bindings = load_bindings(config)
    spawn_parts = [float(x) for x in args.spawn.split(",")]
    if len(spawn_parts) != 3:
        raise SystemExit("--spawn 需要 x,y,yaw_deg")
    spawn = tuple(spawn_parts)

    robot_zip = None
    if args.scene.suffix == ".zip":
        import zipfile
        with zipfile.ZipFile(args.scene) as archive:
            if "mujoco/unitree_g1/g1_29dof_with_hand.xml" in archive.namelist():
                robot_zip = args.scene
    if args.room:
        if robot_zip is None:
            raise SystemExit("--room 纯环境需要配合含 G1 的 --scene <g1.zip>")
        model = load_package(args.room.read_bytes(), robot_zip=robot_zip)
    else:
        model = (mj.MjModel.from_xml_path(str(args.scene)) if args.scene.suffix == ".xml"
                 else load_package(args.scene.read_bytes()))

    if args.wbc:
        policy = WBC(args.wbc)
    elif args.vla:
        sonic_dir = args.sonic
        if sonic_dir is None:
            env = os.environ.get("SONIC_MODEL_DIR")
            candidates = [Path(env)] if env else []
            candidates += [
                HERE / "sonic_v1_1",
                Path.cwd() / ".sonic_deps/models/policy/sonic_v1_1",
            ]
            sonic_dir = next((p for p in candidates if (p / "model_decoder.onnx").is_file()), None)
        if sonic_dir is None:
            raise SystemExit("--vla 完整 SONIC 闭环需要 --sonic <.../policy/sonic_v1_1>")
        policy = VlaSonic(
            args.vla.resolve(), sonic_dir.resolve(), planner_path=args.planner,
            spawn=spawn, hand_kp=args.hand_kp,
        )
    else:
        policy = None
    sandbox = Sandbox(Scene(model), bindings, policy, robot_zip)
    try:
        web.run_app(sandbox.app(args.origin or ["http://localhost:3000", "http://127.0.0.1:3000"]),
                    host="127.0.0.1", port=args.port, access_log=None)
    finally:
        sandbox.scene.close()
