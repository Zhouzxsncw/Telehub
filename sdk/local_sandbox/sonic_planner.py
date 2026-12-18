"""SONIC v1.1 locomotion planner + controller (vendored from GR00T-WholeBodyControl).

Only the ONNX planner/controller pieces are kept so the local sandbox can walk
with the same planner used by the old local-GPU stack.
"""
from __future__ import annotations

import math
import threading
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Optional, Sequence

import numpy as np

G1_NUM_MOTORS = 29
LOWER_BODY_MUJOCO_INDICES = np.arange(0, 12, dtype=int)

from sonic import (  # noqa: E402
    DEFAULT_ANGLES,
    ISAACLAB_TO_MUJOCO,
    LOWER_BODY_ISAACLAB_IN_MUJOCO,
    LOWER_BODY_MUJOCO_INDICES,
    MUJOCO_TO_ISAACLAB,
    calc_heading_quat_wxyz,
    euler_z_to_quat_wxyz,
    quat_conj_wxyz,
    quat_mul_wxyz,
    quat_slerp_wxyz,
    quat_to_rot_matrix_wxyz,
    quat_unit_wxyz,
    quat_wxyz_to_rot6d,
)

UPPER_BODY_MUJOCO_INDICES = np.arange(12, 29, dtype=int)


class LocomotionMode:
    """Locomotion mode IDs matching `localmotion_kplanner.hpp::LocomotionMode`."""

    IDLE = 0
    SLOW_WALK = 1
    WALK = 2
    RUN = 3
    IDLE_SQUAT = 4
    IDLE_KNEEL_TWO_LEGS = 5
    IDLE_KNEEL = 6
    IDLE_LYING_FACE_DOWN = 7
    CRAWLING = 8
    IDLE_BOXING = 9
    WALK_BOXING = 10
    LEFT_PUNCH = 11
    RIGHT_PUNCH = 12
    RANDOM_PUNCH = 13
    ELBOW_CRAWLING = 14
    LEFT_HOOK = 15
    RIGHT_HOOK = 16
    FORWARD_JUMP = 17
    STEALTH_WALK = 18
    INJURED_WALK = 19
    LEDGE_WALKING = 20
    OBJECT_CARRYING = 21
    STEALTH_WALK_2 = 22
    HAPPY_DANCE_WALK = 23
    ZOMBIE_WALK = 24
    GUN_WALK = 25
    SCARE_WALK = 26


@dataclass
class SonicMotionSequence:
    """50 Hz reference trajectory fed into SONIC encoder & planner context.

    - `joint_pos` / `joint_vel`: shape `[T, 29]` in IsaacLab joint ordering.
    - `body_pos`: shape `[T, 3]` root world position `[x, y, z]`.
    - `body_quat`: shape `[T, 4]` root quaternion in `wxyz` order.
    """

    joint_pos: np.ndarray
    joint_vel: np.ndarray
    body_pos: np.ndarray
    body_quat: np.ndarray

    def __post_init__(self) -> None:
        self.joint_pos = np.asarray(self.joint_pos, dtype=np.float64)
        self.joint_vel = np.asarray(self.joint_vel, dtype=np.float64)
        self.body_pos = np.asarray(self.body_pos, dtype=np.float64)
        self.body_quat = np.asarray(self.body_quat, dtype=np.float64)
        n = self.joint_pos.shape[0]
        if n <= 0 or self.joint_pos.shape != (n, G1_NUM_MOTORS):
            raise ValueError(f"Invalid joint_pos shape: {self.joint_pos.shape}")
        if self.joint_vel.shape != (n, G1_NUM_MOTORS):
            raise ValueError(f"Invalid joint_vel shape: {self.joint_vel.shape}")
        if self.body_pos.shape != (n, 3):
            raise ValueError(f"Invalid body_pos shape: {self.body_pos.shape}")
        if self.body_quat.shape != (n, 4):
            raise ValueError(f"Invalid body_quat shape: {self.body_quat.shape}")

    @property
    def timesteps(self) -> int:
        return int(self.joint_pos.shape[0])




def _create_ort_session(
    model_path: Path,
    *,
    use_cuda: bool = True,
    intra_op_threads: int = 2,
):
    import onnxruntime as ort

    if not model_path.exists():
        raise FileNotFoundError(f"ONNX model not found: {model_path}")
    if use_cuda and hasattr(ort, "preload_dlls"):
        try:
            ort.preload_dlls()
        except Exception:
            pass
    providers = (
        ["CUDAExecutionProvider", "CPUExecutionProvider"]
        if use_cuda
        else ["CPUExecutionProvider"]
    )
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = int(intra_op_threads)
    opts.inter_op_num_threads = 1
    opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return ort.InferenceSession(str(model_path), sess_options=opts, providers=providers)




def blend_planner_motions(
    old_motion: SonicMotionSequence,
    new_motion: SonicMotionSequence,
    current_frame: int,
    gen_frame: int,
    *,
    blend_frames: int = 8,
) -> SonicMotionSequence:
    """Blend `old_motion` from `current_frame` into `new_motion` anchored at `gen_frame`."""
    cur_f = max(0, min(int(current_frame), old_motion.timesteps - 1))
    new_len = int(gen_frame) - cur_f + new_motion.timesteps
    if new_len <= 0:
        return new_motion

    blend_start = max(0, int(gen_frame) - cur_f)
    denom = float(max(1, int(blend_frames)))

    q_out = np.empty((new_len, G1_NUM_MOTORS), dtype=np.float64)
    dq_out = np.empty((new_len, G1_NUM_MOTORS), dtype=np.float64)
    pos_out = np.empty((new_len, 3), dtype=np.float64)
    quat_out = np.empty((new_len, 4), dtype=np.float64)

    for f in range(new_len):
        f_old = min(max(f + cur_f, 0), old_motion.timesteps - 1)
        f_new = min(max(f + cur_f - int(gen_frame), 0), new_motion.timesteps - 1)
        w_new = min(1.0, max(0.0, float(f - blend_start) / denom))
        w_old = 1.0 - w_new

        q_out[f] = w_old * old_motion.joint_pos[f_old] + w_new * new_motion.joint_pos[f_new]
        dq_out[f] = w_old * old_motion.joint_vel[f_old] + w_new * new_motion.joint_vel[f_new]
        pos_out[f] = w_old * old_motion.body_pos[f_old] + w_new * new_motion.body_pos[f_new]
        quat_out[f] = quat_slerp_wxyz(old_motion.body_quat[f_old], new_motion.body_quat[f_new], w_new)

    return SonicMotionSequence(
        joint_pos=q_out,
        joint_vel=dq_out,
        body_pos=pos_out,
        body_quat=quat_out,
    )



class SonicLocomotionPlanner:
    """ONNX Runtime wrapper for `planner_sonic.onnx` matching `localmotion_kplanner.hpp`."""

    DEFAULT_HEIGHT = 0.788740
    LOOK_AHEAD_STEPS = 2

    def __init__(
        self,
        model_path: str | Path,
        *,
        use_cuda: bool = True,
        intra_op_threads: int = 2,
    ) -> None:
        self.model_path = Path(model_path)
        self.session = _create_ort_session(
            self.model_path,
            use_cuda=use_cuda,
            intra_op_threads=intra_op_threads,
        )
        self.active_providers = self.session.get_providers()
        self._has_specific_target = np.zeros((1, 1), dtype=np.int64)
        self._specific_pos = np.zeros((1, 4, 3), dtype=np.float32)
        self._specific_heading = np.zeros((1, 4), dtype=np.float32)
        # Matches localmotion_kplanner_tensorrt.hpp V2 token mask [0,0,0,1,1,1,0,0,0,0,0]
        self._allowed_tokens = np.array([[0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0]], dtype=np.int64)

    @staticmethod
    def _resample_to_50hz(mujoco_qpos_30hz: np.ndarray, num_pred_frames: int) -> SonicMotionSequence:
        n30 = int(num_pred_frames)
        if n30 <= 0 or n30 > mujoco_qpos_30hz.shape[0]:
            raise ValueError(f"Invalid planner num_pred_frames={n30}")
        seq30 = mujoco_qpos_30hz[:n30]
        if not np.isfinite(seq30).all():
            raise RuntimeError("Planner produced non-finite mujoco_qpos")

        motion_seconds = float(n30) / 30.0
        n50 = max(2, int(math.floor(motion_seconds * 50.0)))

        q_il_out = np.empty((n50, G1_NUM_MOTORS), dtype=np.float64)
        pos_out = np.empty((n50, 3), dtype=np.float64)
        quat_out = np.empty((n50, 4), dtype=np.float64)

        for f50 in range(n50):
            t = float(f50) / 50.0
            f30 = t * 30.0
            f0 = min(int(math.floor(f30)), n30 - 1)
            f1 = min(f0 + 1, n30 - 1)
            frac = f30 - f0
            w0 = 1.0 - frac
            w1 = frac

            pos_out[f50] = w0 * seq30[f0, :3] + w1 * seq30[f1, :3]
            quat_out[f50] = quat_slerp_wxyz(seq30[f0, 3:7], seq30[f1, 3:7], frac)
            q_mj_interp = w0 * seq30[f0, 7:36] + w1 * seq30[f1, 7:36]
            q_il_out[f50] = q_mj_interp[MUJOCO_TO_ISAACLAB]

        dq_il_out = np.empty_like(q_il_out)
        if n50 >= 2:
            dq_il_out[:-1] = (q_il_out[1:] - q_il_out[:-1]) * 50.0
            dq_il_out[-1] = dq_il_out[-2]
        else:
            dq_il_out[0] = 0.0

        return SonicMotionSequence(
            joint_pos=q_il_out,
            joint_vel=dq_il_out,
            body_pos=pos_out,
            body_quat=quat_out,
        )

    def _run_planner(
        self,
        context_4x36: np.ndarray,
        *,
        mode: int,
        target_vel: float,
        target_height: float,
        movement_direction: Sequence[float],
        facing_direction: Sequence[float],
        random_seed: int,
    ) -> SonicMotionSequence:
        inputs = {
            "context_mujoco_qpos": context_4x36.reshape(1, 4, 36).astype(np.float32),
            "target_vel": np.array([float(target_vel)], dtype=np.float32),
            "mode": np.array([int(mode)], dtype=np.int64),
            "movement_direction": np.asarray(movement_direction, dtype=np.float32).reshape(1, 3),
            "facing_direction": np.asarray(facing_direction, dtype=np.float32).reshape(1, 3),
            "random_seed": np.array([int(random_seed)], dtype=np.int64),
            "height": np.array([float(target_height)], dtype=np.float32),
            "has_specific_target": self._has_specific_target,
            "specific_target_positions": self._specific_pos,
            "specific_target_headings": self._specific_heading,
            "allowed_pred_num_tokens": self._allowed_tokens,
        }
        qpos_out, num_frames = self.session.run(None, inputs)
        return self._resample_to_50hz(qpos_out[0], int(num_frames[0]))

    def initialize(
        self,
        q_mujoco: Sequence[float] | np.ndarray,
        *,
        default_height: float = DEFAULT_HEIGHT,
        random_seed: int = 1234,
    ) -> SonicMotionSequence:
        """Build 4 identical zero-yaw standing context frames and generate initial IDLE motion."""
        q_mj = np.asarray(q_mujoco, dtype=np.float32).reshape(G1_NUM_MOTORS)
        ctx = np.zeros((4, 36), dtype=np.float32)
        ctx[:, 2] = float(default_height)
        ctx[:, 3] = 1.0  # wxyz identity
        ctx[:, 7:36] = q_mj
        return self._run_planner(
            ctx,
            mode=LocomotionMode.IDLE,
            target_vel=-1.0,
            target_height=-1.0,
            movement_direction=(0.0, 0.0, 0.0),
            facing_direction=(1.0, 0.0, 0.0),
            random_seed=random_seed,
        )

    def replan(
        self,
        motion: SonicMotionSequence,
        gen_frame: int,
        *,
        mode: int,
        target_vel: float = -1.0,
        target_height: float = -1.0,
        movement_direction: Sequence[float] = (0.0, 0.0, 0.0),
        facing_direction: Sequence[float] = (1.0, 0.0, 0.0),
        random_seed: int = 1234,
    ) -> SonicMotionSequence:
        """Sample 4 30 Hz context frames from `motion` at `gen_frame` and generate next trajectory."""
        gen_time = float(max(0, int(gen_frame))) / 50.0
        ctx = np.zeros((4, 36), dtype=np.float32)
        for n in range(4):
            t = gen_time + float(n) / 30.0
            f_50 = t * 50.0
            f0 = min(int(math.floor(f_50)), motion.timesteps - 1)
            f1 = min(f0 + 1, motion.timesteps - 1)
            frac = f_50 - f0
            w0 = 1.0 - frac
            w1 = frac

            ctx[n, :3] = (w0 * motion.body_pos[f0] + w1 * motion.body_pos[f1]).astype(np.float32)
            ctx[n, 3:7] = quat_slerp_wxyz(
                motion.body_quat[f0], motion.body_quat[f1], frac
            ).astype(np.float32)
            q_il = w0 * motion.joint_pos[f0] + w1 * motion.joint_pos[f1]
            ctx[n, 7:36] = q_il[ISAACLAB_TO_MUJOCO].astype(np.float32)

        return self._run_planner(
            ctx,
            mode=mode,
            target_vel=target_vel,
            target_height=target_height,
            movement_direction=movement_direction,
            facing_direction=facing_direction,
            random_seed=random_seed,
        )


class SonicPlannerController:
    """Thread-safe async locomotion planner coordinator for 50 Hz closed-loop control.

    Runs `SonicLocomotionPlanner.replan()` in a background thread whenever commands change
    or on periodic dynamic intervals while letting the 50 Hz control loop step lock-free.
    """

    STATIC_MODES = (
        LocomotionMode.IDLE,
        LocomotionMode.IDLE_SQUAT,
        LocomotionMode.IDLE_KNEEL_TWO_LEGS,
        LocomotionMode.IDLE_KNEEL,
        LocomotionMode.IDLE_LYING_FACE_DOWN,
        LocomotionMode.IDLE_BOXING,
    )
    IDLE_ADAPT_TRIGGER = 0.10
    IDLE_ADAPT_STOP = 0.05
    IDLE_RECOVER_TRIGGER = 0.045
    IDLE_BLEND_ALPHA = 0.02

    def __init__(
        self,
        planner: SonicLocomotionPlanner,
        *,
        replan_interval_s: float = 0.8,
        look_ahead_steps: int = 3,
    ) -> None:
        self.planner = planner
        self.replan_interval_s = float(replan_interval_s)
        self.look_ahead_steps = int(look_ahead_steps)

        self._lock = threading.Lock()
        self._wakeup = threading.Event()
        self._stop = threading.Event()
        self._replan_done = threading.Event()
        self._thread: Optional[threading.Thread] = None

        self._motion: Optional[SonicMotionSequence] = None
        self._frame = 0
        self._pending_replan: Optional[tuple[SonicMotionSequence, int]] = None
        self._last_plan_mono = 0.0
        self._last_planned_cmd: Optional[tuple] = None
        self._cmd: tuple = (
            LocomotionMode.IDLE,
            -1.0,
            -1.0,
            (0.0, 0.0, 0.0),
            (1.0, 0.0, 0.0),
        )
        self._idle_readapt_state: str = "IDLE"
        self._idle_readapt_stored: bool = False
        self._idle_readapt_original_targets = np.zeros(G1_NUM_MOTORS, dtype=np.float64)
        self.replan_count = 0
        self.last_error: Optional[str] = None

    @property
    def idle_readapt_state(self) -> str:
        with self._lock:
            return self._idle_readapt_state

    def initialize(self, q_mujoco: Sequence[float] | np.ndarray) -> SonicMotionSequence:
        motion = self.planner.initialize(q_mujoco)
        with self._lock:
            self._motion = motion
            self._frame = 0
            self._pending_replan = None
            self._last_plan_mono = time.monotonic()
            self._last_planned_cmd = self._cmd
            self._idle_readapt_stored = False
            self._idle_readapt_state = "IDLE"
        return motion

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(
            target=self._worker_loop, name="SonicPlannerWorker", daemon=True
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._wakeup.set()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None

    def set_command(
        self,
        *,
        mode: int = LocomotionMode.IDLE,
        target_vel: float = -1.0,
        target_height: float = -1.0,
        movement_direction: Sequence[float] = (0.0, 0.0, 0.0),
        facing_direction: Sequence[float] = (1.0, 0.0, 0.0),
        wait_for_replan_s: float = 0.0,
    ) -> None:
        cmd = (
            int(mode),
            float(target_vel),
            float(target_height),
            tuple(float(v) for v in movement_direction),
            tuple(float(v) for v in facing_direction),
        )
        self._replan_done.clear()
        with self._lock:
            self._cmd = cmd
        self._wakeup.set()
        if wait_for_replan_s > 0.0:
            self._replan_done.wait(timeout=float(wait_for_replan_s))

    def _apply_idle_readapt_unlocked(
        self,
        motion: SonicMotionSequence,
        last_frame: int,
        q_mujoco: Sequence[float] | np.ndarray,
    ) -> None:
        """Mirror C++ g1_deploy_onnx_ref.cpp double-threshold IDLE lower-body readaptation."""
        q_mj = np.asarray(q_mujoco, dtype=np.float64).reshape(G1_NUM_MOTORS)
        il_indices = LOWER_BODY_ISAACLAB_IN_MUJOCO
        mj_indices = MUJOCO_TO_ISAACLAB[il_indices]

        if not self._idle_readapt_stored:
            self._idle_readapt_original_targets[il_indices] = motion.joint_pos[last_frame, il_indices]
            self._idle_readapt_stored = True
            self._idle_readapt_state = "IDLE"

        cur_targets = motion.joint_pos[last_frame, il_indices]
        actual = q_mj[mj_indices]
        avg_error = float(np.mean(np.abs(cur_targets - actual)))

        if self._idle_readapt_state == "IDLE":
            if avg_error > self.IDLE_ADAPT_TRIGGER:
                self._idle_readapt_state = "ADAPTING"
            elif avg_error < self.IDLE_RECOVER_TRIGGER:
                self._idle_readapt_state = "RECOVERING"
        elif self._idle_readapt_state == "ADAPTING":
            if avg_error < self.IDLE_ADAPT_STOP:
                self._idle_readapt_state = "IDLE"
        elif self._idle_readapt_state == "RECOVERING":
            if avg_error > self.IDLE_ADAPT_TRIGGER:
                self._idle_readapt_state = "ADAPTING"

        alpha = self.IDLE_BLEND_ALPHA
        if self._idle_readapt_state == "ADAPTING":
            motion.joint_pos[last_frame, il_indices] = (
                (1.0 - alpha) * cur_targets + alpha * actual
            )
        elif self._idle_readapt_state == "RECOVERING":
            orig = self._idle_readapt_original_targets[il_indices]
            motion.joint_pos[last_frame, il_indices] = (
                (1.0 - alpha) * cur_targets + alpha * orig
            )

    def step(
        self,
        *,
        play: bool = True,
        q_mujoco: Optional[Sequence[float] | np.ndarray] = None,
    ) -> tuple[SonicMotionSequence, int]:
        """Advance 1 control tick at 50 Hz, blending any completed planner update."""
        with self._lock:
            if self._motion is None:
                raise RuntimeError("SonicPlannerController.initialize() must be called first")
            if self._pending_replan is not None:
                new_motion, gen_frame = self._pending_replan
                self._pending_replan = None
                self._motion = blend_planner_motions(
                    self._motion, new_motion, self._frame, gen_frame, blend_frames=8
                )
                self._frame = 0
                self._idle_readapt_stored = False
                self._idle_readapt_state = "IDLE"

            motion = self._motion
            frame_to_use = self._frame
            if play:
                next_frame = self._frame + 1
                if next_frame >= motion.timesteps:
                    next_frame = motion.timesteps - 1
                    if self._cmd[0] == LocomotionMode.IDLE and q_mujoco is not None:
                        self._apply_idle_readapt_unlocked(motion, next_frame, q_mujoco)
                self._frame = next_frame
            need_periodic = (
                self._cmd != self._last_planned_cmd
                or (
                    play
                    and self._cmd[0] not in self.STATIC_MODES
                    and (
                        (time.monotonic() - self._last_plan_mono) >= self.replan_interval_s
                        or self._frame >= max(0, motion.timesteps - 25)
                    )
                )
            )
        if need_periodic:
            self._wakeup.set()
        return motion, frame_to_use

    def _worker_loop(self) -> None:
        while not self._stop.is_set():
            self._wakeup.wait(timeout=0.05)
            self._wakeup.clear()
            if self._stop.is_set():
                break
            with self._lock:
                if self._motion is None or self._pending_replan is not None:
                    continue
                now = time.monotonic()
                cmd = self._cmd
                cmd_changed = cmd != self._last_planned_cmd
                due_periodic = (
                    cmd[0] not in self.STATIC_MODES
                    and (
                        (now - self._last_plan_mono) >= self.replan_interval_s
                        or self._frame >= max(0, self._motion.timesteps - 25)
                    )
                )
                if not cmd_changed and not due_periodic:
                    continue
                motion_snap = self._motion
                gen_frame = min(self._frame + self.look_ahead_steps, motion_snap.timesteps - 1)

            try:
                new_motion = self.planner.replan(
                    motion_snap,
                    gen_frame,
                    mode=cmd[0],
                    target_vel=cmd[1],
                    target_height=cmd[2],
                    movement_direction=cmd[3],
                    facing_direction=cmd[4],
                )
                with self._lock:
                    self._pending_replan = (new_motion, gen_frame)
                    self._last_planned_cmd = cmd
                    self._last_plan_mono = time.monotonic()
                    self.replan_count += 1
                self._replan_done.set()
            except Exception as exc:
                self.last_error = str(exc)


# ---------------------------------------------------------------------------
# SONIC v1.1 Observation Builder & ONNX Policy Runner
# ---------------------------------------------------------------------------


