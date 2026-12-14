"""
TeleHub v2.1 外部开发者策略适配 SDK（严格对齐 Unitree G1 + TongRobot + SONIC + GR00T 实测链路）

使用说明：
1. 模式 A（VLA + 平台 SONIC，推荐）：继承 TongRobotVLAPolicy，实现 on_init() 与 step()；
   - step() 支持返回单步动作 (64,)/(7,)/(7,) 或多步 Action Chunk (T, 64)/(T, 7)/(T, 7)（如 T=40）；
   - 如需接入 GR00T 原生 RTC（Real-Time Chunking），可读取 step(..., options) 并在 VLAAction 中返回 normalized_action。
2. 模式 B（自定义全身 WBC）：继承 TongRobotWBCPolicy，实现 on_init() 与 step()；
   - 直接输出 29 轴身体 PD 目标（可参考 G1_DEFAULT_ANGLES / G1_DEFAULT_KPS / G1_DEFAULT_KDS）。
3. 架构边界（重要）：
   - 本 SDK 仅依赖 Python 标准库与 NumPy，不包含任何 TongRobot ZMQ/DDS 底层通信代码；
   - 用户策略运行在平台 B 端无外网沙盒容器（--network=none）中，相机、状态、SONIC 平衡、手柄遥操与 VLA 热切换均由平台 B 端统一托管。
4. 上传前务必在本机运行冒烟自检：
   - 运行内置示例：python tongrobot_vla_sdk.py
   - 校验自定义策略：python tongrobot_vla_sdk.py --entrypoint main:MyVLAPolicy --steps 20

重要坐标系与关节顺序约定（严格锁定，不可更改）：
- imu_quat: [w, x, y, z]（标量 w 在前，Unitree SDK / MuJoCo 约定；注意区分 xyzw）
- q_full / dq_full (29 维): Unitree G1 29 轴 MuJoCo / 硬件顺序（见 G1_SDK_29_JOINTS）
- left_hand_q / right_hand_q (7 维): Dex3-1 灵巧手 7 轴关节顺序（见 DEX3_HAND_7_JOINTS）
- motion_token (64 维): SONIC 潜变量，平台硬护栏要求所有元素有限且 |x| <= 1.25
"""

from __future__ import annotations

import argparse
from abc import ABC, abstractmethod
from dataclasses import dataclass
import importlib
import inspect
import json
import math
import sys
import time
from typing import Any, Optional

import numpy as np

SDK_VERSION = "2.1.0"

# ==================== 平台锁定维度与安全边界 ====================

G1_NUM_MOTORS: int = 29
DEX3_NUM_JOINTS: int = 7
MOTION_TOKEN_DIM: int = 64
MOTION_TOKEN_ABS_LIMIT: float = 1.25  # 对齐 DualModelRtcEngine.validate_model_action 硬护栏
NORMALIZED_ACTION_DIM: int = MOTION_TOKEN_DIM + DEX3_NUM_JOINTS * 2  # 78 = 64 + 7 + 7


# ==================== 平台锁定关节顺序（MuJoCo / Unitree SDK 顺序） ====================

G1_SDK_29_JOINTS: tuple[str, ...] = (
    # Left leg (0..5)
    "left_hip_pitch",
    "left_hip_roll",
    "left_hip_yaw",
    "left_knee",
    "left_ankle_pitch",
    "left_ankle_roll",
    # Right leg (6..11)
    "right_hip_pitch",
    "right_hip_roll",
    "right_hip_yaw",
    "right_knee",
    "right_ankle_pitch",
    "right_ankle_roll",
    # Waist (12..14)
    "waist_yaw",
    "waist_roll",
    "waist_pitch",
    # Left arm (15..21)
    "left_shoulder_pitch",
    "left_shoulder_roll",
    "left_shoulder_yaw",
    "left_elbow",
    "left_wrist_roll",
    "left_wrist_pitch",
    "left_wrist_yaw",
    # Right arm (22..28)
    "right_shoulder_pitch",
    "right_shoulder_roll",
    "right_shoulder_yaw",
    "right_elbow",
    "right_wrist_roll",
    "right_wrist_pitch",
    "right_wrist_yaw",
)

DEX3_HAND_7_JOINTS: tuple[str, ...] = (
    "thumb_0",
    "thumb_1",
    "thumb_2",
    "middle_0",
    "middle_1",
    "index_0",
    "index_1",
)

# Unitree DDS Dex3 顺序 [0..6] -> Isaac-GR00T unitree_g1_sonic state.{left,right}_hand 顺序
# 严格对齐 3pkg run_vla_inference.py:244-251 + G1 RobotModel（[3, 4, 5, 6, 0, 1, 2]，且左手做 [5,6]=[3,4] 硬件耦合）
DEX3_DDS_TO_GROOT_STATE_IDX: np.ndarray = np.array([3, 4, 5, 6, 0, 1, 2], dtype=np.int64)


# ==================== G1 / SONIC 精确运动学与 PD 参考常量 ====================
# 与 GR00T-WholeBodyControl / gear_sonic_deploy/policy_parameters.hpp 严格一致

ISAACLAB_TO_MUJOCO: np.ndarray = np.array(
    [
        0, 3, 6, 9, 13, 17, 1, 4, 7, 10, 14, 18, 2, 5, 8,
        11, 15, 19, 21, 23, 25, 27, 12, 16, 20, 22, 24, 26, 28,
    ],
    dtype=np.int64,
)

MUJOCO_TO_ISAACLAB: np.ndarray = np.array(
    [
        0, 6, 12, 1, 7, 13, 2, 8, 14, 3, 9, 15, 22, 4, 10,
        16, 23, 5, 11, 17, 24, 18, 25, 19, 26, 20, 27, 21, 28,
    ],
    dtype=np.int64,
)

# 17 维上肢（腰 3 + 双臂 14）在 MuJoCo 29 轴中的 IsaacLab 交错顺序索引
UPPER_BODY_ISAACLAB_IN_MUJOCO: tuple[int, ...] = (
    12, 13, 14,  # waist: yaw, roll, pitch
    15, 22,      # L/R shoulder_pitch
    16, 23,      # L/R shoulder_roll
    17, 24,      # L/R shoulder_yaw
    18, 25,      # L/R elbow
    19, 26,      # L/R wrist_roll
    20, 27,      # L/R wrist_pitch
    21, 28,      # L/R wrist_yaw
)

_ARMATURE_5020 = 0.003609725
_ARMATURE_7520_14 = 0.010177520
_ARMATURE_7520_22 = 0.025101925
_ARMATURE_4010 = 0.00425
_NATURAL_FREQ = 10.0 * 2.0 * math.pi
_DAMPING_RATIO = 2.0

_STIFFNESS_5020 = _ARMATURE_5020 * _NATURAL_FREQ * _NATURAL_FREQ
_STIFFNESS_7520_14 = _ARMATURE_7520_14 * _NATURAL_FREQ * _NATURAL_FREQ
_STIFFNESS_7520_22 = _ARMATURE_7520_22 * _NATURAL_FREQ * _NATURAL_FREQ
_STIFFNESS_4010 = _ARMATURE_4010 * _NATURAL_FREQ * _NATURAL_FREQ

_DAMPING_5020 = 2.0 * _DAMPING_RATIO * _ARMATURE_5020 * _NATURAL_FREQ
_DAMPING_7520_14 = 2.0 * _DAMPING_RATIO * _ARMATURE_7520_14 * _NATURAL_FREQ
_DAMPING_7520_22 = 2.0 * _DAMPING_RATIO * _ARMATURE_7520_22 * _NATURAL_FREQ
_DAMPING_4010 = 2.0 * _DAMPING_RATIO * _ARMATURE_4010 * _NATURAL_FREQ

_EFFORT_LIMIT_5020 = 25.0
_EFFORT_LIMIT_7520_14 = 88.0
_EFFORT_LIMIT_7520_22 = 139.0
_EFFORT_LIMIT_4010 = 5.0

G1_DEFAULT_ANGLES: np.ndarray = np.array(
    [
        -0.312, 0.0, 0.0, 0.669, -0.363, 0.0,
        -0.312, 0.0, 0.0, 0.669, -0.363, 0.0,
        0.0, 0.0, 0.0,
        0.2, 0.2, 0.0, 0.6, 0.0, 0.0, 0.0,
        0.2, -0.2, 0.0, 0.6, 0.0, 0.0, 0.0,
    ],
    dtype=np.float32,
)

G1_DEFAULT_KPS: np.ndarray = np.array(
    [
        _STIFFNESS_7520_22, _STIFFNESS_7520_22, _STIFFNESS_7520_14, _STIFFNESS_7520_22,
        2.0 * _STIFFNESS_5020, 2.0 * _STIFFNESS_5020,
        _STIFFNESS_7520_22, _STIFFNESS_7520_22, _STIFFNESS_7520_14, _STIFFNESS_7520_22,
        2.0 * _STIFFNESS_5020, 2.0 * _STIFFNESS_5020,
        _STIFFNESS_7520_14, 2.0 * _STIFFNESS_5020, 2.0 * _STIFFNESS_5020,
        _STIFFNESS_5020, _STIFFNESS_5020, _STIFFNESS_5020, _STIFFNESS_5020,
        _STIFFNESS_5020, _STIFFNESS_4010, _STIFFNESS_4010,
        _STIFFNESS_5020, _STIFFNESS_5020, _STIFFNESS_5020, _STIFFNESS_5020,
        _STIFFNESS_5020, _STIFFNESS_4010, _STIFFNESS_4010,
    ],
    dtype=np.float32,
)

G1_DEFAULT_KDS: np.ndarray = np.array(
    [
        _DAMPING_7520_22, _DAMPING_7520_22, _DAMPING_7520_14, _DAMPING_7520_22,
        2.0 * _DAMPING_5020, 2.0 * _DAMPING_5020,
        _DAMPING_7520_22, _DAMPING_7520_22, _DAMPING_7520_14, _DAMPING_7520_22,
        2.0 * _DAMPING_5020, 2.0 * _DAMPING_5020,
        _DAMPING_7520_14, 2.0 * _DAMPING_5020, 2.0 * _DAMPING_5020,
        _DAMPING_5020, _DAMPING_5020, _DAMPING_5020, _DAMPING_5020,
        _DAMPING_5020, _DAMPING_4010, _DAMPING_4010,
        _DAMPING_5020, _DAMPING_5020, _DAMPING_5020, _DAMPING_5020,
        _DAMPING_5020, _DAMPING_4010, _DAMPING_4010,
    ],
    dtype=np.float32,
)

G1_ACTION_SCALE: np.ndarray = np.array(
    [
        0.25 * _EFFORT_LIMIT_7520_22 / _STIFFNESS_7520_22,
        0.25 * _EFFORT_LIMIT_7520_22 / _STIFFNESS_7520_22,
        0.25 * _EFFORT_LIMIT_7520_14 / _STIFFNESS_7520_14,
        0.25 * _EFFORT_LIMIT_7520_22 / _STIFFNESS_7520_22,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_7520_22 / _STIFFNESS_7520_22,
        0.25 * _EFFORT_LIMIT_7520_22 / _STIFFNESS_7520_22,
        0.25 * _EFFORT_LIMIT_7520_14 / _STIFFNESS_7520_14,
        0.25 * _EFFORT_LIMIT_7520_22 / _STIFFNESS_7520_22,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_7520_14 / _STIFFNESS_7520_14,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_4010 / _STIFFNESS_4010,
        0.25 * _EFFORT_LIMIT_4010 / _STIFFNESS_4010,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_5020 / _STIFFNESS_5020,
        0.25 * _EFFORT_LIMIT_4010 / _STIFFNESS_4010,
        0.25 * _EFFORT_LIMIT_4010 / _STIFFNESS_4010,
    ],
    dtype=np.float32,
)


def quat_to_projected_gravity(imu_quat: np.ndarray) -> np.ndarray:
    """将世界系重力 [0, 0, -1] 通过 [w, x, y, z] 四元数旋转至机身坐标系。"""
    q = np.asarray(imu_quat, dtype=np.float64).reshape(4)
    norm = float(np.linalg.norm(q))
    if norm < 1e-8 or not np.isfinite(norm):
        return np.array([0.0, 0.0, -1.0], dtype=np.float32)
    w, x, y, z = q / norm
    gx = 2.0 * (w * y - x * z)
    gy = -2.0 * (w * x + y * z)
    gz = -(w * w - x * x - y * y + z * z)
    return np.array([gx, gy, gz], dtype=np.float32)


# ==================== 标准观测与动作数据结构 ====================


@dataclass
class VLAObservation:
    """平台 B 端在每一步推理时喂给用户策略容器的标准观测对象"""

    ts: float                         # B 端 Unix 时间戳 (s)
    q_full: np.ndarray                # shape (29,) float32, G1 全身关节角 (rad), G1_SDK_29_JOINTS 顺序
    dq_full: np.ndarray               # shape (29,) float32, G1 全身关节速度 (rad/s), G1_SDK_29_JOINTS 顺序
    left_hand_q: np.ndarray           # shape (7,)  float32, 左手 Dex3-1 当前关节角, DEX3_HAND_7_JOINTS 顺序
    right_hand_q: np.ndarray          # shape (7,)  float32, 右手 Dex3-1 当前关节角, DEX3_HAND_7_JOINTS 顺序
    imu_quat: np.ndarray              # shape (4,)  float32, [w, x, y, z]（标量 w 在前）
    camera_4_rgb: np.ndarray          # shape (H, W, 3) uint8, 头部第一人称 RGB 图像
    projected_gravity: Optional[np.ndarray] = None  # shape (3,) float32, 机身坐标系重力方向（缺省时由 imu_quat 自动推算）

    def get_projected_gravity(self) -> np.ndarray:
        if self.projected_gravity is not None:
            return np.asarray(self.projected_gravity, dtype=np.float32).reshape(3)
        return quat_to_projected_gravity(self.imu_quat)

    def to_groot_observation(self, prompt: str) -> dict[str, Any]:
        """转换为 Isaac-GR00T `unitree_g1_sonic` 标准嵌套观测字典（shape 前置 B=1, T=1）。"""
        q = np.asarray(self.q_full, dtype=np.float32).reshape(G1_NUM_MOTORS)
        lh_raw = np.asarray(self.left_hand_q, dtype=np.float32).reshape(DEX3_NUM_JOINTS).copy()
        # 严格对齐 3pkg run_vla_inference.py:244-245：左手硬件耦合（index 复制 middle）
        lh_raw[5] = lh_raw[3]
        lh_raw[6] = lh_raw[4]
        lh = lh_raw[DEX3_DDS_TO_GROOT_STATE_IDX]
        rh = np.asarray(self.right_hand_q, dtype=np.float32).reshape(DEX3_NUM_JOINTS)[
            DEX3_DDS_TO_GROOT_STATE_IDX
        ]
        pg = self.get_projected_gravity()
        img = np.asarray(self.camera_4_rgb, dtype=np.uint8)
        return {
            "video": {
                "ego_view": img[None, None, ...],
            },
            "state": {
                "left_leg": q[0:6][None, None, :],
                "right_leg": q[6:12][None, None, :],
                "waist": q[12:15][None, None, :],
                "left_arm": q[15:22][None, None, :],
                "right_arm": q[22:29][None, None, :],
                "left_hand": lh[None, None, :],
                "right_hand": rh[None, None, :],
                "projected_gravity": pg[None, None, :],
            },
            "language": {
                "annotation.human.task_description": [[str(prompt)]],
            },
        }


@dataclass
class VLAAction:
    """
    VLA → SONIC 混合动作输出（严格对齐 GR00T-WholeBodyControl / DualModelRtcEngine）：
    - motion_token:      shape (64,) 或 (T, 64) 或 (1, T, 64) float32，|x| <= 1.25
    - left_hand_joints:  shape (7,)  或 (T, 7)  或 (1, T, 7)  float32
    - right_hand_joints: shape (7,)  或 (T, 7)  或 (1, T, 7)  float32
    - normalized_action: 可选，shape (T, 78) 或 (1, T, 78) float32，供 GR00T Native RTC 平滑衔接使用
    """

    motion_token: np.ndarray
    left_hand_joints: np.ndarray
    right_hand_joints: np.ndarray
    normalized_action: Optional[np.ndarray] = None


@dataclass
class WBCAction:
    """模式 B（自定义全身 WBC）：直接输出 29 轴身体 PD 目标与可选双手关节角"""

    q_des: np.ndarray                 # shape (29,) float32, 目标关节角 (rad)
    kp: np.ndarray                    # shape (29,) float32, 刚度增益 (>= 0)
    kd: np.ndarray                    # shape (29,) float32, 阻尼增益 (>= 0)
    left_hand_joints: Optional[np.ndarray] = None   # shape (7,) float32
    right_hand_joints: Optional[np.ndarray] = None  # shape (7,) float32


# ==================== 抽象基类（平台强制契约） ====================


class TongRobotVLAPolicy(ABC):
    """所有模式 A（VLA + 平台 SONIC）用户策略必须继承此基类"""

    @abstractmethod
    def on_init(self, config: dict[str, Any]) -> None:
        """容器启动预热阶段调用一次。在此加载 .pt / .safetensors / .onnx 权重到 GPU，禁止在 step() 重复加载。"""
        raise NotImplementedError

    def reset(self) -> None:
        """每次从手柄遥操切换至 VLA 接管、暂停冻结或切换任务时调用，用于清空历史帧队列或 Action Chunk 缓存"""
        pass

    @abstractmethod
    def step(
        self,
        obs: VLAObservation,
        prompt: str,
        options: Optional[dict[str, Any]] = None,
    ) -> VLAAction:
        """
        异步推理主函数（单步 5~30 Hz 或 Action Chunk 1~5 Hz），返回 VLAAction。

        参数说明：
        - obs:     标准观测（图像 + 29 轴关节 + 14 轴双手 + IMU 四元数）
        - prompt:  自然语言指令（如 "pick up the box on the table"）
        - options: 可选扩展字典（平台启用 GR00T Native RTC 时传入 rtc_prev_action / rtc_frozen_steps 等，
                   普通策略可直接忽略该参数，旧版 2 参数签名 `step(self, obs, prompt)` 亦向下兼容）
        """
        raise NotImplementedError


class TongRobotWBCPolicy(ABC):
    """模式 B（自定义全身 WBC）用户策略基类，以 50 Hz 接管全身关节控制"""

    @abstractmethod
    def on_init(self, config: dict[str, Any]) -> None:
        raise NotImplementedError

    def reset(self) -> None:
        pass

    @abstractmethod
    def step(self, obs: VLAObservation, cmd_vel: tuple[float, float, float]) -> WBCAction:
        """cmd_vel = (vx, vy, wz)"""
        raise NotImplementedError


# ==================== 动作规范化与安全护栏校验 ====================


def _normalize_vla_field(arr: Any, name: str, width: int) -> np.ndarray:
    """将单步 [D]、多步 [T, D] 或带 batch 维 [1, T, D] 统一规范为 [T, D] float32。"""
    values = np.asarray(arr, dtype=np.float32)
    if values.ndim == 3 and values.shape[0] == 1:
        values = values[0]
    if values.ndim == 1:
        values = values[None, :]
    if values.ndim != 2 or values.shape[1] != width or values.shape[0] <= 0:
        raise ValueError(
            f"incompatible {name}: expected [{width}], [T, {width}], or [1, T, {width}], got {tuple(np.asarray(arr).shape)}"
        )
    if not np.all(np.isfinite(values)):
        raise ValueError(f"{name} contains NaN or Inf")
    return np.ascontiguousarray(values, dtype=np.float32)


def validate_vla_action(
    action: VLAAction,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, Optional[np.ndarray]]:
    """
    严格校验 VLAAction 并规范化为 (motion_token[T,64], left_hand[T,7], right_hand[T,7], normalized_action)。
    规则与 GR00T-WholeBodyControl DualModelRtcEngine.validate_model_action 完全一致。
    """
    if not isinstance(action, VLAAction):
        raise TypeError(f"policy must return VLAAction, got {type(action).__name__}")

    token = _normalize_vla_field(action.motion_token, "motion_token", MOTION_TOKEN_DIM)
    left = _normalize_vla_field(action.left_hand_joints, "left_hand_joints", DEX3_NUM_JOINTS)
    right = _normalize_vla_field(action.right_hand_joints, "right_hand_joints", DEX3_NUM_JOINTS)

    if not (token.shape[0] == left.shape[0] == right.shape[0]):
        raise ValueError(
            f"action horizons mismatch: motion_token={token.shape[0]}, "
            f"left_hand_joints={left.shape[0]}, right_hand_joints={right.shape[0]}"
        )

    max_abs = float(np.max(np.abs(token)))
    if max_abs > MOTION_TOKEN_ABS_LIMIT:
        raise ValueError(
            f"motion_token exceeds SONIC bounds: max(|x|)={max_abs:.4f} > {MOTION_TOKEN_ABS_LIMIT}"
        )

    norm_act: Optional[np.ndarray] = None
    if action.normalized_action is not None:
        norm_act = _normalize_vla_field(
            action.normalized_action, "normalized_action", NORMALIZED_ACTION_DIM
        )
        if norm_act.shape[0] != token.shape[0]:
            raise ValueError(
                f"normalized_action horizon {norm_act.shape[0]} != action horizon {token.shape[0]}"
            )
    return token, left, right, norm_act


def validate_wbc_action(action: WBCAction) -> None:
    """严格校验模式 B 自定义全身 WBCAction。"""
    if not isinstance(action, WBCAction):
        raise TypeError(f"policy must return WBCAction, got {type(action).__name__}")
    for name, arr in (("q_des", action.q_des), ("kp", action.kp), ("kd", action.kd)):
        vals = np.asarray(arr, dtype=np.float32)
        if vals.shape != (G1_NUM_MOTORS,):
            raise ValueError(f"{name} shape {vals.shape} != ({G1_NUM_MOTORS},)")
        if not np.all(np.isfinite(vals)):
            raise ValueError(f"{name} contains NaN or Inf")
        if name in ("kp", "kd") and float(np.min(vals)) < 0.0:
            raise ValueError(f"{name} must be non-negative, got min={float(np.min(vals)):.4f}")
    for name, arr in (
        ("left_hand_joints", action.left_hand_joints),
        ("right_hand_joints", action.right_hand_joints),
    ):
        if arr is None:
            continue
        vals = np.asarray(arr, dtype=np.float32)
        if vals.shape != (DEX3_NUM_JOINTS,):
            raise ValueError(f"{name} shape {vals.shape} != ({DEX3_NUM_JOINTS},)")
        if not np.all(np.isfinite(vals)):
            raise ValueError(f"{name} contains NaN or Inf")


def invoke_vla_step(
    policy: TongRobotVLAPolicy,
    obs: VLAObservation,
    prompt: str,
    options: Optional[dict[str, Any]] = None,
) -> VLAAction:
    """兼容 2 参数 `step(obs, prompt)` 与 3 参数 `step(obs, prompt, options)` 的统一调用辅助函数。"""
    sig = inspect.signature(policy.step)
    params = list(sig.parameters.values())
    has_varargs = any(
        p.kind in (inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD)
        for p in params
    )
    if has_varargs or len(params) >= 3 or "options" in sig.parameters:
        return policy.step(obs, prompt, options)
    return policy.step(obs, prompt)  # type: ignore[call-arg]


# ==================== 开发者适配示例 ====================


class ExampleMyVLAPolicy(TongRobotVLAPolicy):
    """开发者自定义 VLA 策略参考实现（提交时在 manifest.yaml 中配置 entrypoint: main:ExampleMyVLAPolicy）"""

    def __init__(self) -> None:
        self.model: Optional[Any] = None
        self.device = "cuda"
        self.action_chunk_size = 40

    def on_init(self, config: dict[str, Any]) -> None:
        weights_path = config.get("weights_path", "./weights/model.safetensors")
        self.action_chunk_size = max(1, int(config.get("action_chunk_size", 40)))
        print(
            f"[ExampleMyVLAPolicy] Loading weights from {weights_path} on {self.device} "
            f"(chunk={self.action_chunk_size})..."
        )
        self.model = "DUMMY_LOADED"

    def reset(self) -> None:
        pass

    def step(
        self,
        obs: VLAObservation,
        prompt: str,
        options: Optional[dict[str, Any]] = None,
    ) -> VLAAction:
        del prompt, options
        horizon = self.action_chunk_size
        motion_token = np.zeros((horizon, MOTION_TOKEN_DIM), dtype=np.float32)
        left_hand = np.repeat(obs.left_hand_q.astype(np.float32)[None, :], horizon, axis=0)
        right_hand = np.repeat(obs.right_hand_q.astype(np.float32)[None, :], horizon, axis=0)
        return VLAAction(
            motion_token=motion_token,
            left_hand_joints=left_hand,
            right_hand_joints=right_hand,
        )


class ExampleMyWBCPolicy(TongRobotWBCPolicy):
    """开发者自定义全身 WBC 策略参考实现（模式 B：50 Hz 直接输出 29 轴 PD 目标）"""

    def on_init(self, config: dict[str, Any]) -> None:
        print(f"[ExampleMyWBCPolicy] Initialized with config keys: {sorted(config.keys())}")

    def reset(self) -> None:
        pass

    def step(self, obs: VLAObservation, cmd_vel: tuple[float, float, float]) -> WBCAction:
        del cmd_vel
        return WBCAction(
            q_des=G1_DEFAULT_ANGLES.copy(),
            kp=G1_DEFAULT_KPS.copy(),
            kd=G1_DEFAULT_KDS.copy(),
            left_hand_joints=obs.left_hand_q.astype(np.float32).copy(),
            right_hand_joints=obs.right_hand_q.astype(np.float32).copy(),
        )


# ==================== 本地冒烟自检工具 (tongrobot-check) ====================


def load_policy_class(entrypoint: str) -> type[TongRobotVLAPolicy] | type[TongRobotWBCPolicy]:
    """解析 `module.path:ClassName` 格式的策略入口。"""
    if ":" not in entrypoint:
        raise ValueError(f"Invalid entrypoint {entrypoint!r}, expected 'module:ClassName'")
    mod_name, cls_name = entrypoint.split(":", 1)
    module = importlib.import_module(mod_name)
    cls = getattr(module, cls_name)
    if not isinstance(cls, type) or not issubclass(cls, (TongRobotVLAPolicy, TongRobotWBCPolicy)):
        raise TypeError(
            f"{entrypoint} must be a subclass of TongRobotVLAPolicy or TongRobotWBCPolicy"
        )
    return cls


def make_dummy_observation(height: int = 480, width: int = 640) -> VLAObservation:
    """构造一帧标准格式的模拟观测，用于离线冒烟自检。"""
    return VLAObservation(
        ts=time.time(),
        q_full=G1_DEFAULT_ANGLES.copy(),
        dq_full=np.zeros((G1_NUM_MOTORS,), dtype=np.float32),
        left_hand_q=np.zeros((DEX3_NUM_JOINTS,), dtype=np.float32),
        right_hand_q=np.zeros((DEX3_NUM_JOINTS,), dtype=np.float32),
        imu_quat=np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32),
        camera_4_rgb=np.zeros((height, width, 3), dtype=np.uint8),
        projected_gravity=np.array([0.0, 0.0, -1.0], dtype=np.float32),
    )


def run_local_self_check(
    policy_cls: type[TongRobotVLAPolicy] | type[TongRobotWBCPolicy],
    config: Optional[dict[str, Any]] = None,
    steps: int = 20,
    max_step_ms: float = 200.0,
    prompt: str = "pick up the box on the table",
) -> dict[str, Any]:
    """上传前在开发者本机运行，提前拦截 90% 的维度、NaN、SONIC 越界与超时错误。"""
    is_vla = issubclass(policy_cls, TongRobotVLAPolicy)
    mode_label = "VLA (Mode A)" if is_vla else "WBC (Mode B)"
    print(f"=== Running TongRobot {mode_label} Local Self-Check ({steps} steps, SDK v{SDK_VERSION}) ===")
    policy = policy_cls()
    policy.on_init(dict(config or {}))
    policy.reset()

    dummy_obs = make_dummy_observation()
    latencies_ms: list[float] = []
    detected_horizon: Optional[int] = None
    rtc_supported: bool = False

    for i in range(steps):
        t0 = time.perf_counter()
        if is_vla:
            action = invoke_vla_step(policy, dummy_obs, prompt=prompt, options=None)  # type: ignore[arg-type]
            dt_ms = (time.perf_counter() - t0) * 1000.0
            token, _left, _right, norm_act = validate_vla_action(action)
            detected_horizon = int(token.shape[0])
            if norm_act is not None:
                rtc_supported = True
        else:
            wbc_action = policy.step(dummy_obs, cmd_vel=(0.0, 0.0, 0.0))  # type: ignore[arg-type]
            dt_ms = (time.perf_counter() - t0) * 1000.0
            validate_wbc_action(wbc_action)
        latencies_ms.append(dt_ms)

    avg_ms = float(np.mean(latencies_ms))
    p95_ms = float(np.percentile(latencies_ms, 95))
    report: dict[str, Any] = {
        "passed": True,
        "sdk_version": SDK_VERSION,
        "mode": "vla_with_sonic" if is_vla else "custom_wbc",
        "steps_completed": steps,
        "action_horizon": detected_horizon,
        "rtc_supported": rtc_supported,
        "avg_step_ms": round(avg_ms, 3),
        "p95_step_ms": round(p95_ms, 3),
    }
    extra = f" | horizon={detected_horizon} | rtc={'on' if rtc_supported else 'off'}" if is_vla else ""
    print(f"[PASS] {steps}/{steps} steps OK | avg: {avg_ms:.2f} ms | p95: {p95_ms:.2f} ms{extra}")
    if p95_ms > max_step_ms:
        print(f"[WARN] p95 latency ({p95_ms:.2f} ms) exceeds recommended {max_step_ms} ms")
    return report


def _main() -> None:
    parser = argparse.ArgumentParser(description="TongRobot VLA/WBC SDK 本地冒烟自检工具")
    parser.add_argument(
        "--entrypoint",
        default="",
        help="自定义策略入口（module:ClassName），留空则运行内置 ExampleMyVLAPolicy",
    )
    parser.add_argument("--steps", type=int, default=20, help="冒烟推理步数（默认 20）")
    parser.add_argument("--max-step-ms", type=float, default=200.0, help="建议单步耗时上限 (ms)")
    parser.add_argument("--config-json", default="{}", help="传给 on_init(config) 的 JSON 字符串")
    parser.add_argument("--prompt", default="pick up the box on the table", help="测试文本指令")
    args = parser.parse_args()

    if "" not in sys.path:
        sys.path.insert(0, "")
    # 避免直接以 `python tongrobot_vla_sdk.py` 运行时，用户模块 `import tongrobot_vla_sdk` 产生重复基类实例
    sys.modules.setdefault("tongrobot_vla_sdk", sys.modules[__name__])
    cfg = json.loads(args.config_json)
    cls = load_policy_class(args.entrypoint) if args.entrypoint else ExampleMyVLAPolicy
    run_local_self_check(
        cls,
        config=cfg,
        steps=args.steps,
        max_step_ms=args.max_step_ms,
        prompt=args.prompt,
    )


if __name__ == "__main__":
    _main()
