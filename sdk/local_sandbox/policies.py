"""Local adapters. Only run code from a trusted local model workspace."""
import math
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import mujoco as mj
import numpy as np
import yaml

from sonic import DEFAULT_ANGLES, INITIAL_MOTION_TOKEN, SonicDecoder
from sonic_planner import LocomotionMode, SonicLocomotionPlanner, SonicPlannerController


def joints(m, part):
    return np.array([i for i in range(m.nu) if part in m.actuator(i).name], dtype=int)


class WBC:
    """Unitree G1 velocity policy using the SDK's 29 motor ordering."""
    name = "G1 · WBC"

    def __init__(self, root):
        import onnxruntime as ort
        self.cfg = yaml.safe_load((root / "deploy.yaml").read_text())
        self.net = ort.InferenceSession(str(root / "policy.onnx"), providers=["CPUExecutionProvider"])
        self.default = np.asarray(self.cfg["default_joint_pos"], dtype=float)
        self.scale = np.asarray(self.cfg["actions"]["JointPositionAction"]["scale"], dtype=float)
        # stiffness/damping are SDK motor order; policy order is joint_ids_map.
        self.ids = np.asarray(self.cfg["joint_ids_map"], dtype=int)
        self.stiffness = np.asarray(self.cfg["stiffness"], dtype=float)[self.ids]
        self.damping = np.asarray(self.cfg["damping"], dtype=float)[self.ids]
        self.height_command = float(
            (self.cfg.get("commands") or {}).get("base_height", {}).get("default", 0.78)
        )

    def bind(self, scene):
        m = scene.model
        body = [i for i in range(m.nu) if "_hand_" not in m.actuator(i).name]
        if len(body) != 29 or m.jnt_type[0] != mj.mjtJoint.mjJNT_FREE:
            raise ValueError("WBC 要求 G1 29 轴场景")
        if [m.actuator(i).name for i in body][0] != "left_hip_pitch":
            raise ValueError("不支持的 G1 执行器排列")
        self.motors = np.array(body)[self.ids]
        j = m.actuator_trnid[self.motors, 0]
        self.q, self.v = m.jnt_qposadr[j], m.jnt_dofadr[j]
        scene.data.qpos[self.q] = self.default
        self.history = {}
        self.last = np.zeros(29)
        self.next_step = 0
        mj.mj_forward(m, scene.data)

    def step(self, scene, held, state):
        m, d = scene.model, scene.data
        if d.time >= self.next_step:
            self.next_step = d.time + self.cfg["step_dt"] - 1e-8
            w, x, y, z = d.qpos[3:7]
            terms = dict(base_ang_vel=d.qvel[3:6],
                         projected_gravity=[2*(w*y-x*z), -2*(w*x+y*z), 2*(x*x+y*y)-1],
                         velocity_commands=[0.5*("forward" in held)-0.3*("back" in held),
                                            0.25*(("left" in held)-("right" in held)),
                                            0.4*(("turnLeft" in held)-("turnRight" in held))],
                         height_command=[self.height_command],
                         joint_pos_rel=d.qpos[self.q]-self.default, joint_vel_rel=d.qvel[self.v],
                         last_action=self.last)
            obs = []
            for key, cfg in self.cfg["observations"].items():
                t = np.asarray(terms[key]) * cfg["scale"]
                history = self.history.setdefault(key, [t]*cfg["history_length"])
                history.pop(0)
                history.append(t)
                obs.extend(history)
            start = time.perf_counter()
            feed = {self.net.get_inputs()[0].name: np.concatenate(obs).astype("f")[None]}
            self.last = self.net.run(None, feed)[0].reshape(29)
            if not np.isfinite(self.last).all():
                raise ValueError("策略输出无效")
            state["inferMs"] = round((time.perf_counter()-start)*1000, 2)
            state["steps"] += 1
        target = self.default + self.last*self.scale
        d.ctrl[self.motors] = (target-d.qpos[self.q])*self.stiffness - d.qvel[self.v]*self.damping
        mj.mj_step(m, d)


class VlaSonic:
    """3pkg GR00T VLA + SONIC v1.1 full-body pipeline (walk / pick / place in MuJoCo)."""

    name = "GR00T · SONIC"

    def __init__(self, root, sonic_dir, planner_path=None, spawn=(0.0, 0.0, 0.0), hand_kp=5.0):
        root = Path(root)
        code = root / "code"
        sys.path[:0] = [str(code), str(code / "Isaac-GR00T")]
        from main import DualVLAPolicy
        from tongrobot_vla_sdk import VLAObservation
        self.obs_cls = VLAObservation
        self.policy = DualVLAPolicy()
        cfg = yaml.safe_load((code / "manifest.yaml").read_text())
        self.slots = {s["name"]: str(k) for k, s in cfg["slots"].items()}
        self.policy.on_init(dict(cfg, models_dir=str(root / "models")))
        self.sonic = SonicDecoder(sonic_dir)
        if planner_path is None:
            cand = Path(sonic_dir).parents[1] / "planner/target_vel/V2/planner_sonic.onnx"
            planner_path = cand if cand.is_file() else None
        self.planner = None
        self.planner_ctrl = None
        if planner_path is not None and Path(planner_path).is_file():
            self.planner = SonicLocomotionPlanner(planner_path, use_cuda=False)
            self.planner_ctrl = SonicPlannerController(self.planner)
        self.spawn = (float(spawn[0]), float(spawn[1]), float(spawn[2]))
        self.hand_kp = float(hand_kp)
        self.slot = "pick"
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.tick = 0
        self.epoch = 0
        self.job = None
        self.job_wall = 0.0
        self.last_result_wall = -1e9
        self.chunk = None
        self.last_token = INITIAL_MOTION_TOKEN.copy()
        self.last_raw = np.zeros(29)
        self.applied_hL = np.zeros(7)
        self.applied_hR = np.zeros(7)
        self.blend_from = None
        self.blend_left = 0.0
        self.facing_yaw = math.radians(self.spawn[2])
        self.planner_cmd = None
        self.walking = False
        self.mode = "planner"
        self.box_q = None

    def bind(self, scene):
        m, d = scene.model, scene.data
        body = [i for i in range(m.nu) if "_hand_" not in m.actuator(i).name]
        lh, rh = joints(m, "left_hand_"), joints(m, "right_hand_")
        if (len(body), len(lh), len(rh)) != (29, 7, 7) or "head_camera" not in [m.camera(i).name for i in range(m.ncam)]:
            raise ValueError("VLA+SONIC 要求 G1 双手及 head_camera 场景")
        j = m.actuator_trnid[np.r_[body, lh, rh], 0]
        q, v = m.jnt_qposadr[j], m.jnt_dofadr[j]
        self.body_act = np.asarray(body, dtype=int)
        self.lh_act, self.rh_act = np.asarray(lh, dtype=int), np.asarray(rh, dtype=int)
        self.body_q, self.body_dq = q[:29], v[:29]
        self.lh_q, self.lh_dq = q[29:36], v[29:36]
        self.rh_q, self.rh_dq = q[36:43], v[36:43]
        box_joint = mj.mj_name2id(m, mj.mjtObj.mjOBJ_JOINT, "chocolate_box_freejoint")
        self.box_q = int(m.jnt_qposadr[box_joint]) if box_joint >= 0 else None

        x, y, yaw_deg = self.spawn
        yaw = math.radians(yaw_deg)
        d.qpos[:7] = [x, y, 0.785, math.cos(yaw / 2), 0.0, 0.0, math.sin(yaw / 2)]
        d.qpos[self.body_q] = DEFAULT_ANGLES
        d.qvel[:] = 0.0
        mj.mj_forward(m, d)

        self.sonic.reset()
        self.last_raw = np.zeros(29)
        self.last_token = INITIAL_MOTION_TOKEN.copy()
        self.applied_hL = np.zeros(7)
        self.applied_hR = np.zeros(7)
        self.blend_from = None
        self.blend_left = 0.0
        self.chunk = None
        self.job = None
        self.epoch += 1
        self.last_result_wall = -1e9
        self.tick = 0
        self.facing_yaw = yaw
        self.planner_cmd = None
        self.walking = False
        self.mode = "planner"
        if self.planner_ctrl is not None:
            self.planner_ctrl.stop()
            self.planner_ctrl.set_command(
                mode=LocomotionMode.IDLE, target_vel=-1.0, target_height=-1.0,
                movement_direction=(0.0, 0.0, 0.0),
                facing_direction=(math.cos(yaw), math.sin(yaw), 0.0),
            )
            self.planner_ctrl.initialize(d.qpos[self.body_q])
            self.planner_ctrl.start()

    def set_slot(self, slot):
        if slot not in self.slots:
            raise ValueError(f"未知 VLA 槽位 {slot!r}")
        self.slot = slot
        self.chunk = None
        self.job = None
        self.epoch += 1
        self.last_result_wall = -1e9
        self.blend_from = (self.applied_hL.copy(), self.applied_hR.copy())
        self.blend_left = 0.3

    def _build_obs(self, scene):
        d = scene.data
        return self.obs_cls(
            time.time(),
            d.qpos[self.body_q].astype(np.float32),
            d.qvel[self.body_dq].astype(np.float32),
            d.qpos[self.lh_q].astype(np.float32),
            d.qpos[self.rh_q].astype(np.float32),
            d.qpos[3:7].astype(np.float32),
            scene.rgb("head_camera").copy(),
        )

    def _predict(self, obs, key, epoch):
        t0 = time.perf_counter()
        result = self.policy.step(obs, "", {"slot": key})
        tok = np.asarray(result.motion_token).reshape(-1, 64)
        lh = np.asarray(result.left_hand_joints).reshape(-1, 7)
        rh = np.asarray(result.right_hand_joints).reshape(-1, 7)
        return epoch, tok, lh, rh, round((time.perf_counter() - t0) * 1000, 1)

    def _walk_control(self, scene, held):
        d = scene.data
        fwd = (1.0 if "forward" in held else 0.0) - (1.0 if "back" in held else 0.0)
        left = (1.0 if "left" in held else 0.0) - (1.0 if "right" in held else 0.0)
        turn = (1.0 if "turnLeft" in held else 0.0) - (1.0 if "turnRight" in held else 0.0)
        if turn:
            self.facing_yaw += turn * 1.2 * 0.02
        mag = math.hypot(fwd, left)
        self.walking = mag > 1e-6
        if self.planner_ctrl is None:
            self.last_token = INITIAL_MOTION_TOKEN.copy()
            return
        cy, sy = math.cos(self.facing_yaw), math.sin(self.facing_yaw)
        face = (cy, sy, 0.0)
        if self.walking:
            fwd, left = fwd / mag, left / mag
            move = (cy * fwd - sy * left, sy * fwd + cy * left, 0.0)
            cmd = (LocomotionMode.SLOW_WALK, 0.5, -1.0, move, face)
        else:
            move = (0.0, 0.0, 0.0)
            cmd = (LocomotionMode.IDLE, -1.0, -1.0, move, face)
        if cmd != self.planner_cmd:
            self.planner_cmd = cmd
            self.planner_ctrl.set_command(
                mode=cmd[0], target_vel=cmd[1], target_height=-1.0,
                movement_direction=cmd[3], facing_direction=cmd[4],
            )
        motion, frame = self.planner_ctrl.step(play=True, q_mujoco=d.qpos[self.body_q])
        enc = self.sonic.build_g1_encoder_obs(motion=motion, motion_frame=frame, play=True)
        self.last_token = np.asarray(self.sonic.encode(enc)[0], dtype=np.float32).reshape(64)

    def step(self, scene, held, state):
        m, d = scene.model, scene.data
        vla_active = bool(state.get("running"))
        move_keys = {"forward", "back", "left", "right", "turnLeft", "turnRight"}
        if not vla_active and self.job is not None:
            self.epoch += 1
            self.job = None
            self.chunk = None
        if vla_active:
            self.mode = "vla"
            now = time.monotonic()
            if self.job is None and (self.chunk is None or (now - self.last_result_wall) >= 0.4):
                try:
                    obs = self._build_obs(scene)
                except Exception:
                    obs = None
                if obs is not None:
                    self.job_wall = now
                    self.job = self.pool.submit(self._predict, obs, self.slots[self.slot], self.epoch)
            if self.job is not None and self.job.done():
                job, self.job = self.job, None
                try:
                    epoch, tok, lh, rh, ms = job.result()
                except Exception as exc:
                    self.chunk = None
                    self.epoch += 1
                    raise RuntimeError(f"VLA 推理失败: {exc}")
                if epoch == self.epoch:
                    delay = time.monotonic() - self.job_wall
                    start_idx = int(np.clip(round(delay * 30), 0, len(tok) - 1))
                    self.chunk = (tok, lh, rh, self.tick, start_idx)
                    self.last_result_wall = time.monotonic()
                    state["inferMs"] = ms
                    state["steps"] = int(state.get("steps", 0)) + 1
                    state["tokens"] = [int(x) for x in tok.shape]
            if self.chunk is not None:
                tok, lh, rh, tick0, idx0 = self.chunk
                idx = min(len(tok) - 1, idx0 + int((self.tick - tick0) * 0.02 * 30))
                self.last_token = tok[idx].copy()
                targetL, targetR = lh[idx].astype(float), rh[idx].astype(float)
                if self.blend_left > 0 and self.blend_from is not None:
                    alpha = 1.0 - max(0.0, self.blend_left) / 0.3
                    targetL = (1.0 - alpha) * self.blend_from[0] + alpha * targetL
                    targetR = (1.0 - alpha) * self.blend_from[1] + alpha * targetR
                    self.blend_left = max(0.0, self.blend_left - 0.02)
                    if self.blend_left == 0.0:
                        self.blend_from = None
                self.applied_hL = targetL.copy()
                self.applied_hR = targetR.copy()
        elif self.mode == "vla_hold" and not (held & move_keys):
            self.walking = False
        elif self.mode == "vla" and not (held & move_keys):
            self.mode = "vla_hold"
            self.walking = False
        else:
            self.mode = "planner"
            self._walk_control(scene, held)

        self.sonic.push_state(d.qpos[self.body_q], d.qvel[self.body_dq], d.qpos[3:7], d.qvel[3:6], self.last_raw)
        raw = self.sonic.decode(self.last_token)
        target, kp, kd = self.sonic.targets(raw)
        subs = max(1, min(100, round(0.02 / m.opt.timestep)))
        lo_b, hi_b = m.actuator_ctrlrange[self.body_act, 0], m.actuator_ctrlrange[self.body_act, 1]
        lo_l, hi_l = m.actuator_ctrlrange[self.lh_act, 0], m.actuator_ctrlrange[self.lh_act, 1]
        lo_r, hi_r = m.actuator_ctrlrange[self.rh_act, 0], m.actuator_ctrlrange[self.rh_act, 1]
        for _ in range(subs):
            qb = d.qpos[self.body_q]
            dqb = d.qvel[self.body_dq]
            d.ctrl[self.body_act] = np.clip(kp * (target - qb) - kd * dqb, lo_b, hi_b)
            d.ctrl[self.lh_act] = np.clip(
                self.hand_kp * (self.applied_hL - d.qpos[self.lh_q]) - 0.1 * d.qvel[self.lh_dq], lo_l, hi_l
            )
            d.ctrl[self.rh_act] = np.clip(
                self.hand_kp * (self.applied_hR - d.qpos[self.rh_q]) - 0.1 * d.qvel[self.rh_dq], lo_r, hi_r
            )
            mj.mj_step(m, d)
        self.last_raw = raw
        self.tick += 1
        state["model"] = f"GR00T · {self.slot} · SONIC"
        state["base"] = [round(float(x), 3) for x in d.qpos[:3]]
        if self.box_q is not None:
            state["box"] = [round(float(x), 3) for x in d.qpos[self.box_q:self.box_q + 3]]
        state["walking"] = self.walking
