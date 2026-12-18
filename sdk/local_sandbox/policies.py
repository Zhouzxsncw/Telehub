"""Local adapters. Only run code from a trusted local model workspace."""
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import mujoco as mj
import numpy as np
import yaml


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
                                            0.25*(("left" in held)-("right" in held)), 0],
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


class DualVLA:
    """3pkg simulation preview. Full-body motion tokens require SONIC."""
    name = "GR00T"
    slot = "pick"

    def __init__(self, root):
        code = root / "code"
        sys.path[:0] = [str(code), str(code / "Isaac-GR00T")]
        from main import DualVLAPolicy
        from tongrobot_vla_sdk import VLAObservation
        self.obs = VLAObservation
        self.policy = DualVLAPolicy()
        cfg = yaml.safe_load((code / "manifest.yaml").read_text())
        self.slots = {s["name"]: str(k) for k, s in cfg["slots"].items()}
        self.policy.on_init(dict(cfg, models_dir=str(root / "models")))
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.job = None
        self.epoch = 0

    def bind(self, scene):
        m = scene.model
        body = [i for i in range(m.nu) if "_hand_" not in m.actuator(i).name]
        lh, rh = joints(m, "left_hand_"), joints(m, "right_hand_")
        if (len(body), len(lh), len(rh)) != (29, 7, 7) or "head_camera" not in [m.camera(i).name for i in range(m.ncam)]:
            raise ValueError("双模型预览要求 G1 双手及 head_camera")
        j = m.actuator_trnid[np.r_[body, lh, rh], 0]
        self.q, self.v = m.jnt_qposadr[j], m.jnt_dofadr[j]
        self.epoch += 1

    def predict(self, obs, slot, epoch):
        start = time.perf_counter()
        result = self.policy.step(obs, "", {"slot": self.slots[slot]})
        return epoch, result, round((time.perf_counter()-start)*1000, 1)

    def step(self, scene, held, state):
        d = scene.data
        if self.job is not None:
            if not self.job.done():
                return
            job, self.job = self.job, None
            epoch, result, ms = job.result()
            if epoch == self.epoch:
                state.update(inferMs=ms, steps=state["steps"]+1, tokens=list(result.motion_token.shape))
                d.qpos[self.q[29:]] = np.r_[result.left_hand_joints.reshape(-1, 7)[0],
                                            result.right_hand_joints.reshape(-1, 7)[0]]
                mj.mj_forward(scene.model, d)
        q = d.qpos[self.q].astype("f")
        obs = self.obs(time.time(), q[:29], d.qvel[self.v[:29]].astype("f"), q[29:36], q[36:],
                       d.qpos[3:7].astype("f"), scene.rgb("head_camera").copy())
        self.job = self.pool.submit(self.predict, obs, self.slot, self.epoch)
