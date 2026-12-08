"""
TeleHub v2.0 外部开发者 VLA 策略适配模板（GR00T-WholeBodyControl / SONIC 混合动作接口）

使用说明：
1. 继承 TongRobotVLAPolicy，实现 on_init() 与 step()；
2. 将代码、权重文件（.pt / .safetensors / .onnx）与 manifest.yaml 打包为 .zip 上传；
3. 上传前务必在本地运行 `python tongrobot_vla_sdk.py` 执行冒烟自检（维度/NaN/耗时）。
"""

from __future__ import annotations

import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, Optional

import numpy as np


# ==================== 标准观测与动作数据结构 ====================


@dataclass
class VLAObservation:
    """平台 B 端在每一步推理时喂给用户 VLA 容器的标准观测字典"""
    ts: float                         # B 端 Unix 时间戳 (s)
    q_full: np.ndarray                # shape (29,) float32, G1 全身关节角 (rad)
    dq_full: np.ndarray               # shape (29,) float32, G1 全身关节速度 (rad/s)
    left_hand_q: np.ndarray           # shape (7,)  float32, 左手 Dex3-1 当前关节角
    right_hand_q: np.ndarray          # shape (7,)  float32, 右手 Dex3-1 当前关节角
    imu_quat: np.ndarray              # shape (4,)  float32, [w, x, y, z]
    camera_4_rgb: np.ndarray          # shape (H, W, 3) uint8, 头部第一人称 RGB 图像


@dataclass
class VLAAction:
    """
    VLA → SONIC 混合动作输出（严格对齐 1023 Demo / GR00T-WholeBodyControl）：
    - motion_token:      64 维全身运动潜变量，中转打包为 token_state 喂给 SONIC
    - left_hand_joints:  左手 Dex3-1 目标关节角 (7 维)
    - right_hand_joints: 右手 Dex3-1 目标关节角 (7 维)
    """
    motion_token: np.ndarray          # shape (64,) float32
    left_hand_joints: np.ndarray      # shape (7,)  float32
    right_hand_joints: np.ndarray     # shape (7,)  float32


# ==================== 抽象基类（平台强制契约） ====================


class TongRobotVLAPolicy(ABC):
    """所有模式 A（VLA + 平台 SONIC）用户策略必须继承此基类"""

    @abstractmethod
    def on_init(self, config: dict[str, Any]) -> None:
        """
        容器启动预热阶段调用一次。
        在此加载 .pt / .safetensors / .onnx 权重到 GPU，禁止在 step() 中重复加载。
        """
        raise NotImplementedError

    def reset(self) -> None:
        """每次从手柄遥操切换至 VLA 接管时调用，用于清空历史帧队列或 Action Chunk 缓存"""
        pass

    @abstractmethod
    def step(self, obs: VLAObservation, prompt: str) -> VLAAction:
        """
        异步推理主函数（5~30 Hz）。
        :param obs:    当前时刻机器人状态与第一人称图像
        :param prompt: 前端用户输入的自然语言任务指令（如 "pick up the red cup"）
        :return:       VLAAction (64 + 7 + 7)
        """
        raise NotImplementedError


# ==================== 开发者适配示例 ====================


class ExampleMyVLAPolicy(TongRobotVLAPolicy):
    """开发者自定义策略参考实现（提交时在 manifest.yaml 中配置 entrypoint: main:ExampleMyVLAPolicy）"""

    def __init__(self) -> None:
        self.model: Optional[Any] = None
        self.device = "cuda"

    def on_init(self, config: dict[str, Any]) -> None:
        weights_path = config.get("weights_path", "./weights/model.safetensors")
        print(f"[ExampleMyVLAPolicy] Loading weights from {weights_path} on {self.device}...")
        # 示例：加载 safetensors 或 PyTorch 权重
        # from safetensors.torch import load_file
        # self.model = load_file(weights_path, device=self.device)
        self.model = "DUMMY_LOADED"

    def reset(self) -> None:
        # 清空内部 KV Cache / Action Chunk 队列
        pass

    def step(self, obs: VLAObservation, prompt: str) -> VLAAction:
        # TODO: 替换为真实 VLA 模型前向推理逻辑
        motion_token = np.zeros((64,), dtype=np.float32)
        left_hand = obs.left_hand_q.astype(np.float32).copy()
        right_hand = obs.right_hand_q.astype(np.float32).copy()

        return VLAAction(
            motion_token=motion_token,
            left_hand_joints=left_hand,
            right_hand_joints=right_hand,
        )


# ==================== 本地冒烟自检工具 (tongrobot-check) ====================


def run_local_self_check(
    policy_cls: type[TongRobotVLAPolicy],
    config: Optional[dict[str, Any]] = None,
    steps: int = 20,
    max_step_ms: float = 200.0,
) -> None:
    """上传前在开发者本机运行，提前拦截 90% 的维度、NaN 与超时错误"""
    print(f"=== Running TongRobot VLA Local Self-Check ({steps} steps) ===")
    policy = policy_cls()
    policy.on_init(config or {})
    policy.reset()

    dummy_obs = VLAObservation(
        ts=time.time(),
        q_full=np.zeros((29,), dtype=np.float32),
        dq_full=np.zeros((29,), dtype=np.float32),
        left_hand_q=np.zeros((7,), dtype=np.float32),
        right_hand_q=np.zeros((7,), dtype=np.float32),
        imu_quat=np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32),
        camera_4_rgb=np.zeros((360, 640, 3), dtype=np.uint8),
    )

    latencies_ms: list[float] = []
    for i in range(steps):
        t0 = time.perf_counter()
        action = policy.step(dummy_obs, prompt="pick up the red cup")
        dt_ms = (time.perf_counter() - t0) * 1000.0
        latencies_ms.append(dt_ms)

        # 严格校验输出类型、维度与数值合法性
        assert isinstance(action, VLAAction), f"Step {i}: must return VLAAction"
        assert action.motion_token.shape == (64,), f"motion_token shape {action.motion_token.shape} != (64,)"
        assert action.left_hand_joints.shape == (7,), f"left_hand_joints shape {action.left_hand_joints.shape} != (7,)"
        assert action.right_hand_joints.shape == (7,), f"right_hand_joints shape {action.right_hand_joints.shape} != (7,)"

        for name, arr in [
            ("motion_token", action.motion_token),
            ("left_hand_joints", action.left_hand_joints),
            ("right_hand_joints", action.right_hand_joints),
        ]:
            if not np.all(np.isfinite(arr)):
                raise ValueError(f"Step {i}: {name} contains NaN or Inf!")

    avg_ms = float(np.mean(latencies_ms))
    p95_ms = float(np.percentile(latencies_ms, 95))
    print(f"[PASS] {steps}/{steps} steps OK | avg: {avg_ms:.2f} ms | p95: {p95_ms:.2f} ms")
    if p95_ms > max_step_ms:
        print(f"[WARN] p95 latency ({p95_ms:.2f} ms) exceeds recommended {max_step_ms} ms")


if __name__ == "__main__":
    run_local_self_check(ExampleMyVLAPolicy)