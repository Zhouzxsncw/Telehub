"""SONIC v1.1 latent-token decoder (ONNX) for the local sandbox.

Joint order, PD constants and the 994-D decoder observation follow
GR00T-WholeBodyControl ``gear_sonic/utils/tongrobot_bridge.py`` so latent tokens
from the 3pkg GR00T policies drive the same 29-DoF controller as the old stack.
"""
from __future__ import annotations

import math
from collections import deque
from pathlib import Path
from typing import Optional

import numpy as np

ARMATURE_5020 = 0.003609725
ARMATURE_7520_14 = 0.010177520
ARMATURE_7520_22 = 0.025101925
ARMATURE_4010 = 0.00425

NATURAL_FREQ = 10.0 * 2.0 * math.pi
DAMPING_RATIO = 2.0

STIFFNESS_5020 = ARMATURE_5020 * NATURAL_FREQ * NATURAL_FREQ
STIFFNESS_7520_14 = ARMATURE_7520_14 * NATURAL_FREQ * NATURAL_FREQ
STIFFNESS_7520_22 = ARMATURE_7520_22 * NATURAL_FREQ * NATURAL_FREQ
STIFFNESS_4010 = ARMATURE_4010 * NATURAL_FREQ * NATURAL_FREQ

DAMPING_5020 = 2.0 * DAMPING_RATIO * ARMATURE_5020 * NATURAL_FREQ
DAMPING_7520_14 = 2.0 * DAMPING_RATIO * ARMATURE_7520_14 * NATURAL_FREQ
DAMPING_7520_22 = 2.0 * DAMPING_RATIO * ARMATURE_7520_22 * NATURAL_FREQ
DAMPING_4010 = 2.0 * DAMPING_RATIO * ARMATURE_4010 * NATURAL_FREQ

EFFORT_LIMIT_5020 = 25.0
EFFORT_LIMIT_7520_14 = 88.0
EFFORT_LIMIT_7520_22 = 139.0
EFFORT_LIMIT_4010 = 5.0

G1_NUM_MOTORS = 29
LOWER_BODY_MUJOCO_INDICES = np.arange(0, 12, dtype=int)
LOWER_BODY_ISAACLAB_IN_MUJOCO = np.array(
    [0, 3, 6, 9, 13, 17, 1, 4, 7, 10, 14, 18],
    dtype=int,
)

ISAACLAB_TO_MUJOCO = np.array(
    [
        0, 3, 6, 9, 13, 17, 1, 4, 7, 10, 14, 18, 2, 5, 8,
        11, 15, 19, 21, 23, 25, 27, 12, 16, 20, 22, 24, 26, 28,
    ],
    dtype=int,
)

MUJOCO_TO_ISAACLAB = np.array(
    [
        0, 6, 12, 1, 7, 13, 2, 8, 14, 3, 9, 15, 22, 4, 10,
        16, 23, 5, 11, 17, 24, 18, 25, 19, 26, 20, 27, 21, 28,
    ],
    dtype=int,
)

G1_ACTION_SCALE = np.array(
    [
        0.25 * EFFORT_LIMIT_7520_22 / STIFFNESS_7520_22,
        0.25 * EFFORT_LIMIT_7520_22 / STIFFNESS_7520_22,
        0.25 * EFFORT_LIMIT_7520_14 / STIFFNESS_7520_14,
        0.25 * EFFORT_LIMIT_7520_22 / STIFFNESS_7520_22,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_7520_22 / STIFFNESS_7520_22,
        0.25 * EFFORT_LIMIT_7520_22 / STIFFNESS_7520_22,
        0.25 * EFFORT_LIMIT_7520_14 / STIFFNESS_7520_14,
        0.25 * EFFORT_LIMIT_7520_22 / STIFFNESS_7520_22,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_7520_14 / STIFFNESS_7520_14,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_4010 / STIFFNESS_4010,
        0.25 * EFFORT_LIMIT_4010 / STIFFNESS_4010,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_5020 / STIFFNESS_5020,
        0.25 * EFFORT_LIMIT_4010 / STIFFNESS_4010,
        0.25 * EFFORT_LIMIT_4010 / STIFFNESS_4010,
    ],
    dtype=np.float64,
)

G1_KPS = np.array(
    [
        STIFFNESS_7520_22, STIFFNESS_7520_22, STIFFNESS_7520_14, STIFFNESS_7520_22,
        2.0 * STIFFNESS_5020, 2.0 * STIFFNESS_5020,
        STIFFNESS_7520_22, STIFFNESS_7520_22, STIFFNESS_7520_14, STIFFNESS_7520_22,
        2.0 * STIFFNESS_5020, 2.0 * STIFFNESS_5020,
        STIFFNESS_7520_14, 2.0 * STIFFNESS_5020, 2.0 * STIFFNESS_5020,
        STIFFNESS_5020, STIFFNESS_5020, STIFFNESS_5020, STIFFNESS_5020,
        STIFFNESS_5020, STIFFNESS_4010, STIFFNESS_4010,
        STIFFNESS_5020, STIFFNESS_5020, STIFFNESS_5020, STIFFNESS_5020,
        STIFFNESS_5020, STIFFNESS_4010, STIFFNESS_4010,
    ],
    dtype=np.float64,
)

G1_KDS = np.array(
    [
        DAMPING_7520_22, DAMPING_7520_22, DAMPING_7520_14, DAMPING_7520_22,
        2.0 * DAMPING_5020, 2.0 * DAMPING_5020,
        DAMPING_7520_22, DAMPING_7520_22, DAMPING_7520_14, DAMPING_7520_22,
        2.0 * DAMPING_5020, 2.0 * DAMPING_5020,
        DAMPING_7520_14, 2.0 * DAMPING_5020, 2.0 * DAMPING_5020,
        DAMPING_5020, DAMPING_5020, DAMPING_5020, DAMPING_5020,
        DAMPING_5020, DAMPING_4010, DAMPING_4010,
        DAMPING_5020, DAMPING_5020, DAMPING_5020, DAMPING_5020,
        DAMPING_5020, DAMPING_4010, DAMPING_4010,
    ],
    dtype=np.float64,
)

DEFAULT_ANGLES = np.array(
    [
        -0.312, 0.0, 0.0, 0.669, -0.363, 0.0,
        -0.312, 0.0, 0.0, 0.669, -0.363, 0.0,
        0.0, 0.0, 0.0,
        0.2, 0.2, 0.0, 0.6, 0.0, 0.0, 0.0,
        0.2, -0.2, 0.0, 0.6, 0.0, 0.0, 0.0,
    ],
    dtype=np.float64,
)

# Stable standing token for SONIC v1.1 (from initial_poses.py of the same release).
INITIAL_MOTION_TOKEN = np.array(
    [
        -0.0625, 0.0000, -0.0625, -0.1250, -0.1875, -0.0625, 0.1875,
        0.2500, 0.1875, -0.1250, 0.0625, -0.0625, -0.2500, -0.2500,
        -0.3125, -0.0625, 0.0000, -0.0625, -0.1250, -0.1875, 0.0000,
        -0.2500, 0.0000, -0.2500, -0.0625, 0.0625, 0.1250, -0.1250,
        0.2500, 0.1875, 0.2500, -0.1250, 0.1250, 0.1875, -0.0625,
        0.0000, -0.1875, -0.1875, 0.2500, 0.0000, 0.0000, -0.1250,
        0.0625, 0.0000, -0.0625, -0.0625, 0.1875, -0.0625, 0.0000,
        0.0625, 0.1250, 0.0625, 0.1250, 0.0625, 0.1250, 0.0000,
        0.1250, 0.1875, 0.0000, 0.0000, 0.0625, 0.0625, 0.1875,
        0.0625,
    ],
    dtype=np.float32,
)


def quat_unit_wxyz(quat_wxyz) -> np.ndarray:
    w, x, y, z = np.asarray(quat_wxyz, dtype=np.float64).reshape(4)
    norm = math.sqrt(w * w + x * x + y * y + z * z)
    if norm <= 1e-12:
        return np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float64)
    return np.array([w / norm, x / norm, y / norm, z / norm], dtype=np.float64)


def quat_conj_wxyz(quat_wxyz) -> np.ndarray:
    w, x, y, z = np.asarray(quat_wxyz, dtype=np.float64).reshape(4)
    return np.array([w, -x, -y, -z], dtype=np.float64)


def quat_mul_wxyz(q1_wxyz, q2_wxyz) -> np.ndarray:
    w1, x1, y1, z1 = np.asarray(q1_wxyz, dtype=np.float64).reshape(4)
    w2, x2, y2, z2 = np.asarray(q2_wxyz, dtype=np.float64).reshape(4)
    return np.array(
        [
            w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
            w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
            w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
            w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
        ],
        dtype=np.float64,
    )


def quat_to_rot_matrix_wxyz(quat_wxyz) -> np.ndarray:
    w, x, y, z = quat_unit_wxyz(quat_wxyz)
    return np.array(
        [
            [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - w * z), 2.0 * (x * z + w * y)],
            [2.0 * (x * y + w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - w * x)],
            [2.0 * (x * z - w * y), 2.0 * (y * z + w * x), 1.0 - 2.0 * (x * x + y * y)],
        ],
        dtype=np.float64,
    )


def quat_wxyz_to_rot6d(quat_wxyz) -> np.ndarray:
    return quat_to_rot_matrix_wxyz(quat_wxyz)[:, :2].reshape(6)


def calc_heading_quat_wxyz(quat_wxyz) -> np.ndarray:
    rot = quat_to_rot_matrix_wxyz(quat_wxyz)
    heading = math.atan2(rot[1, 0], rot[0, 0])
    half = 0.5 * heading
    return np.array([math.cos(half), 0.0, 0.0, math.sin(half)], dtype=np.float64)


def euler_z_to_quat_wxyz(angle_rad: float) -> np.ndarray:
    half = 0.5 * float(angle_rad)
    return np.array([math.cos(half), 0.0, 0.0, math.sin(half)], dtype=np.float64)


def quat_slerp_wxyz(q0, q1, alpha: float) -> np.ndarray:
    q0 = quat_unit_wxyz(q0)
    q1 = quat_unit_wxyz(q1)
    dot = float(np.dot(q0, q1))
    if dot < 0.0:
        q1 = -q1
        dot = -dot
    if dot > 0.9995:
        return quat_unit_wxyz(q0 * (1.0 - alpha) + q1 * alpha)
    theta_0 = math.acos(max(-1.0, min(1.0, dot)))
    sin_theta_0 = math.sin(theta_0)
    theta = theta_0 * float(alpha)
    s0 = math.sin(theta_0 - theta) / sin_theta_0
    s1 = math.sin(theta) / sin_theta_0
    return quat_unit_wxyz(s0 * q0 + s1 * q1)


def gravity_dir_from_wxyz(quat_wxyz) -> np.ndarray:
    w, x, y, z = quat_unit_wxyz(quat_wxyz)
    gx = -2.0 * (x * z - w * y)
    gy = -2.0 * (y * z + w * x)
    gz = -(1.0 - 2.0 * (x * x + y * y))
    return np.array([gx, gy, gz], dtype=np.float64)


class SonicDecoder:
    """Decoder-only SONIC v1.1 controller driven by latent motion tokens."""

    DECODER_DIM = 994
    TOKEN_DIM = 64
    HISTORY_LEN = 10

    def __init__(self, model_dir: str | Path, providers: Optional[list[str]] = None) -> None:
        import onnxruntime as ort

        self.model_dir = Path(model_dir)
        decoder_path = self.model_dir / "model_decoder.onnx"
        if not decoder_path.is_file():
            raise FileNotFoundError(f"缺少 SONIC decoder: {decoder_path}")
        available = ort.get_available_providers()
        if providers is None:
            providers = (
                ["CUDAExecutionProvider", "CPUExecutionProvider"]
                if "CUDAExecutionProvider" in available
                else ["CPUExecutionProvider"]
            )
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        opts.inter_op_num_threads = 1
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.session = ort.InferenceSession(str(decoder_path), sess_options=opts, providers=providers)
        self.input_name = self.session.get_inputs()[0].name
        encoder_path = self.model_dir / "model_encoder.onnx"
        self.encoder_session = (
            ort.InferenceSession(str(encoder_path), sess_options=opts, providers=providers)
            if encoder_path.is_file()
            else None
        )
        self.encoder_input_name = (
            self.encoder_session.get_inputs()[0].name if self.encoder_session is not None else None
        )
        self.reset()

    def reset_heading(self) -> None:
        self._latest_base_quat_wxyz = None
        self._init_heading_wxyz = None
        self._init_ref_root_quat_wxyz = None

    def reset(self) -> None:
        self._ang_vel = deque(maxlen=self.HISTORY_LEN)
        self._body_q = deque(maxlen=self.HISTORY_LEN)
        self._body_dq = deque(maxlen=self.HISTORY_LEN)
        self._last_action = deque(maxlen=self.HISTORY_LEN)
        self._gravity = deque(maxlen=self.HISTORY_LEN)
        for _ in range(self.HISTORY_LEN):
            self._ang_vel.append(np.zeros(3, dtype=np.float32))
            self._body_q.append(np.zeros(29, dtype=np.float32))
            self._body_dq.append(np.zeros(29, dtype=np.float32))
            self._last_action.append(np.zeros(29, dtype=np.float32))
            self._gravity.append(np.zeros(3, dtype=np.float32))
        self.reset_heading()

    def push_state(
        self,
        q_mujoco: np.ndarray,
        dq_mujoco: np.ndarray,
        base_quat_wxyz: np.ndarray,
        base_ang_vel: np.ndarray,
        last_action_isaaclab: np.ndarray,
    ) -> None:
        q_mj = np.asarray(q_mujoco, dtype=np.float64).reshape(29)
        dq_mj = np.asarray(dq_mujoco, dtype=np.float64).reshape(29)
        q_norm = quat_unit_wxyz(base_quat_wxyz)
        self._latest_base_quat_wxyz = q_norm
        if self._init_heading_wxyz is None:
            self._init_heading_wxyz = calc_heading_quat_wxyz(q_norm)
        body_q = (q_mj[MUJOCO_TO_ISAACLAB] - DEFAULT_ANGLES[MUJOCO_TO_ISAACLAB]).astype(np.float32)
        self._ang_vel.append(np.asarray(base_ang_vel, dtype=np.float32).reshape(3))
        self._body_q.append(body_q)
        self._body_dq.append(dq_mj[MUJOCO_TO_ISAACLAB].astype(np.float32))
        self._last_action.append(np.asarray(last_action_isaaclab, dtype=np.float32).reshape(29))
        self._gravity.append(gravity_dir_from_wxyz(q_norm).astype(np.float32))

    def build_g1_encoder_obs(
        self,
        motion=None,
        motion_frame: int = 0,
        play: bool = True,
        delta_heading: float = 0.0,
        target_q_mujoco=None,
        target_dq_mujoco=None,
        target_heading_quat_wxyz=None,
    ) -> np.ndarray:
        """Build the 1751-D encoder observation (same layout as the C++ deploy)."""
        robot_heading = (
            calc_heading_quat_wxyz(self._latest_base_quat_wxyz)
            if self._latest_base_quat_wxyz is not None
            else np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float64)
        )
        init_heading = self._init_heading_wxyz if self._init_heading_wxyz is not None else robot_heading
        q_future = np.empty((10, 29), dtype=np.float32)
        dq_future = np.empty((10, 29), dtype=np.float32)
        rot6d_future = np.empty((10, 6), dtype=np.float32)
        if motion is not None:
            cur_f = max(0, min(int(motion_frame), motion.timesteps - 1))
            if self._init_ref_root_quat_wxyz is None:
                self._init_ref_root_quat_wxyz = quat_unit_wxyz(motion.body_quat[cur_f])
            ref_heading_inv = quat_conj_wxyz(calc_heading_quat_wxyz(self._init_ref_root_quat_wxyz))
            apply_delta = quat_mul_wxyz(init_heading, ref_heading_inv)
            if abs(float(delta_heading)) > 1e-12:
                apply_delta = quat_mul_wxyz(euler_z_to_quat_wxyz(delta_heading), apply_delta)
            for k in range(10):
                f_idx = cur_f if not play else min(cur_f + k * 5, motion.timesteps - 1)
                q_future[k] = motion.joint_pos[f_idx].astype(np.float32)
                dq_future[k] = motion.joint_vel[f_idx].astype(np.float32) if play else 0.0
                new_ref_rot = quat_mul_wxyz(apply_delta, motion.body_quat[f_idx])
                rel_q = quat_mul_wxyz(quat_conj_wxyz(robot_heading), new_ref_rot)
                rot6d_future[k] = quat_wxyz_to_rot6d(rel_q).astype(np.float32)
        else:
            q_ref = DEFAULT_ANGLES if target_q_mujoco is None else np.asarray(target_q_mujoco, dtype=np.float64).reshape(29)
            dq_ref = np.zeros(29) if target_dq_mujoco is None else np.asarray(target_dq_mujoco, dtype=np.float64).reshape(29)
            ref_heading = quat_unit_wxyz(target_heading_quat_wxyz) if target_heading_quat_wxyz is not None else init_heading
            if abs(float(delta_heading)) > 1e-12:
                ref_heading = quat_mul_wxyz(euler_z_to_quat_wxyz(delta_heading), ref_heading)
            rel_heading = quat_mul_wxyz(quat_conj_wxyz(robot_heading), ref_heading)
            q_future[:] = q_ref[MUJOCO_TO_ISAACLAB].astype(np.float32)
            dq_future[:] = dq_ref[MUJOCO_TO_ISAACLAB].astype(np.float32)
            rot6d_future[:] = quat_wxyz_to_rot6d(rel_heading).astype(np.float32)
        obs = np.zeros((1, 1751), dtype=np.float32)
        obs[0, 4:294] = q_future.reshape(-1)
        obs[0, 294:584] = dq_future.reshape(-1)
        obs[0, 584:644] = rot6d_future.reshape(-1)
        return obs

    def encode(self, encoder_obs: np.ndarray) -> np.ndarray:
        if self.encoder_session is None:
            raise FileNotFoundError(f"缺少 SONIC encoder: {self.model_dir / 'model_encoder.onnx'}")
        return self.encoder_session.run(None, {self.encoder_input_name: encoder_obs.astype(np.float32)})[0]

    def _build_obs(self, token_state) -> np.ndarray:
        token = np.asarray(token_state, dtype=np.float32).reshape(self.TOKEN_DIM)
        obs = np.empty((1, self.DECODER_DIM), dtype=np.float32)
        offset = 0
        obs[0, offset:offset + 64] = token
        offset += 64
        obs[0, offset:offset + 30] = np.concatenate(list(self._ang_vel), axis=0)
        offset += 30
        obs[0, offset:offset + 290] = np.concatenate(list(self._body_q), axis=0)
        offset += 290
        obs[0, offset:offset + 290] = np.concatenate(list(self._body_dq), axis=0)
        offset += 290
        obs[0, offset:offset + 290] = np.concatenate(list(self._last_action), axis=0)
        offset += 290
        obs[0, offset:offset + 30] = np.concatenate(list(self._gravity), axis=0)
        return obs

    def decode(self, token_state) -> np.ndarray:
        obs = self._build_obs(token_state)
        raw = self.session.run(None, {self.input_name: obs})[0]
        action = np.asarray(raw[0], dtype=np.float64).reshape(29)
        if not np.isfinite(action).all():
            raise RuntimeError("SONIC decoder produced non-finite action")
        return action

    @staticmethod
    def targets(raw_action_isaaclab, kp_scale: Optional[np.ndarray] = None) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        raw = np.asarray(raw_action_isaaclab, dtype=np.float64).reshape(29)
        q_target = DEFAULT_ANGLES + raw[ISAACLAB_TO_MUJOCO] * G1_ACTION_SCALE
        kp = G1_KPS.copy()
        kd = G1_KDS.copy()
        if kp_scale is not None:
            kp = kp * np.asarray(kp_scale, dtype=np.float64).reshape(29)
            kd = kd * np.asarray(kp_scale, dtype=np.float64).reshape(29)
        return q_target, kp, kd
