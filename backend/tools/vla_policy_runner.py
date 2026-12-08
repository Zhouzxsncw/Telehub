#!/usr/bin/env python3
"""
TeleHub B 端用户 VLA 策略加载与桥接运行器（GR00T / LightweightPolicyClient 协议兼容）

职责：
1. 在 B 端沙盒容器（--network=none）或本地测试环境中，按 `entrypoint`（如 `main:MyVLAPolicy`）
   加载用户基于 `sdk/tongrobot_vla_sdk.py` 实现的 `TongRobotVLAPolicy`。
2. 暴露与 `02_GR00T-WholeBodyControl_overlay` 中 `LightweightPolicyClient` / `DualModelRtcEngine`
   100% 兼容的 ZMQ REP 服务端（msgpack + `{"__ndarray_class__": True, "as_npy": bytes}`）：
   - `ping`       -> 健康探活
   - `reset`      -> 转发至 `policy.reset()`（遥操切入 VLA / 暂停冻结时调用）
   - `get_action` -> 将 GR00T `unitree_g1_sonic` 观测字典转换为 `VLAObservation`，调用用户 `policy.step()`，
                     强制通过 `validate_vla_action()` 安全护栏后返回 `action.motion_token` /
                     `action.left_hand_joints` / `action.right_hand_joints` 与可选 `normalized_action`。
3. 支持两种绑定端点：
   - `tcp://127.0.0.1:5552`：可直接对接三包 `xbox_vla_orchestrator.py --policy-host 127.0.0.1 --model1-port 5552`
   - `ipc:///run/telehub/policy.sock`：供 `--network=none` 容器通过宿主机挂载目录与 B 端 Safety Proxy 通信
4. 支持 `--self-check` 无头冒烟验签模式（输出结构化 JSON 报告供平台 A/B `validate` 流程消费）。

示例：
  # 1) 启动为 ZMQ PolicyServer 对接 xbox_vla_orchestrator.py
  python backend/tools/vla_policy_runner.py \
    --workdir /workspace \
    --entrypoint main:ExampleMyVLAPolicy \
    --bind tcp://127.0.0.1:5552

  # 2) 无头冒烟验签模式（输出 JSON 报告）
  python backend/tools/vla_policy_runner.py \
    --workdir /workspace \
    --entrypoint main:ExampleMyVLAPolicy \
    --self-check --steps 50
"""

from __future__ import annotations

import argparse
import io
import json
from pathlib import Path
import signal
import sys
import threading
import time
from typing import Any, Optional

import numpy as np

# 确保可直接导入 TeleHub/sdk/tongrobot_vla_sdk.py
_REPO_ROOT = Path(__file__).resolve().parents[2]
_SDK_DIR = _REPO_ROOT / "sdk"
if str(_SDK_DIR) not in sys.path:
    sys.path.insert(0, str(_SDK_DIR))

from tongrobot_vla_sdk import (  # noqa: E402
    DEX3_NUM_JOINTS,
    G1_DEFAULT_ANGLES,
    G1_NUM_MOTORS,
    SDK_VERSION,
    TongRobotVLAPolicy,
    VLAObservation,
    invoke_vla_step,
    load_policy_class,
    run_local_self_check,
    validate_vla_action,
)


# ==================== Isaac-GR00T / LightweightPolicyClient 线协议编解码 ====================


class GrootMsgSerializer:
    """与 `gear_sonic.utils.inference.lightweight_policy_client.MsgSerializer` 字节级兼容。"""

    @staticmethod
    def _encode(obj: Any) -> Any:
        if isinstance(obj, np.ndarray):
            buf = io.BytesIO()
            np.save(buf, obj, allow_pickle=False)
            return {"__ndarray_class__": True, "as_npy": buf.getvalue()}
        if isinstance(obj, np.generic):
            return obj.item()
        raise TypeError(f"Object of type {type(obj).__name__} is not msgpack serializable")

    @staticmethod
    def _decode(obj: Any) -> Any:
        if isinstance(obj, dict) and "__ndarray_class__" in obj:
            return np.load(io.BytesIO(obj["as_npy"]), allow_pickle=False)
        return obj

    @classmethod
    def to_bytes(cls, data: Any) -> bytes:
        import msgpack

        return msgpack.packb(data, default=cls._encode, use_bin_type=True)

    @classmethod
    def from_bytes(cls, raw: bytes) -> Any:
        import msgpack

        return msgpack.unpackb(raw, object_hook=cls._decode, raw=False)


# ==================== GR00T 观测字典 ↔ VLAObservation 转换 ====================


def _extract_nested(obs: dict[str, Any], group: str, key: str) -> Any:
    """同时兼容嵌套格式 `obs[group][key]` 与扁平点分格式 `obs[f'{group}.{key}']` / `obs[key]`。"""
    nested = obs.get(group)
    if isinstance(nested, dict) and key in nested:
        return nested[key]
    dotted = f"{group}.{key}"
    if dotted in obs:
        return obs[dotted]
    if key in obs:
        return obs[key]
    return None


def _last_frame_1d(arr: Any, expected_dim: int, default: np.ndarray) -> np.ndarray:
    if arr is None:
        return default.astype(np.float32, copy=True)
    vals = np.asarray(arr, dtype=np.float32)
    while vals.ndim > 1:
        vals = vals[-1]
    if vals.shape != (expected_dim,):
        return default.astype(np.float32, copy=True)
    return vals.copy()


def _last_image_hwc(arr: Any) -> np.ndarray:
    if arr is None:
        return np.zeros((480, 640, 3), dtype=np.uint8)
    img = np.asarray(arr)
    while img.ndim > 3:
        img = img[-1]
    if img.ndim != 3:
        return np.zeros((480, 640, 3), dtype=np.uint8)
    if img.dtype != np.uint8:
        img = np.clip(img, 0, 255).astype(np.uint8)
    return np.ascontiguousarray(img)


def _extract_prompt(obs: dict[str, Any], default_prompt: str = "") -> str:
    raw = _extract_nested(obs, "language", "annotation.human.task_description")
    if raw is None:
        raw = _extract_nested(obs, "language", "annotation.language.language_instruction")
    if raw is None:
        raw = obs.get("prompt")
    while isinstance(raw, (list, tuple, np.ndarray)):
        if len(raw) == 0:
            return default_prompt
        raw = raw[0]
    if raw is None:
        return default_prompt
    return str(raw)


def _gravity_to_approx_quat(projected_gravity: np.ndarray) -> np.ndarray:
    """当上游观测仅提供 projected_gravity 而未显式附带 imu_quat 时，近似反推单位四元数 [w, x, y, z]。"""
    g = np.asarray(projected_gravity, dtype=np.float64).reshape(3)
    norm = float(np.linalg.norm(g))
    if norm < 1e-8 or not np.isfinite(norm):
        return np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32)
    g = g / norm
    # 求解将 g_body 旋转回 [0, 0, -1] 的最小弧四元数，使得 R^T [0, 0, -1] = g_body
    ref = np.array([0.0, 0.0, -1.0], dtype=np.float64)
    dot = float(np.clip(np.dot(g, ref), -1.0, 1.0))
    if dot > 1.0 - 1e-6:
        return np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32)
    if dot < -1.0 + 1e-6:
        return np.array([0.0, 1.0, 0.0, 0.0], dtype=np.float32)
    axis = np.cross(g, ref)
    w = 1.0 + dot
    q = np.array([w, axis[0], axis[1], axis[2]], dtype=np.float64)
    q /= float(np.linalg.norm(q))
    return q.astype(np.float32)


def groot_obs_to_vla_observation(
    groot_obs: dict[str, Any],
    default_prompt: str = "",
) -> tuple[VLAObservation, str]:
    """将 `DualModelRtcEngine` 发送的 GR00T 观测字典转换为标准 `VLAObservation` 与 `prompt`。"""
    q_direct = _extract_nested(groot_obs, "state", "q_full")
    if q_direct is not None:
        q_full = _last_frame_1d(q_direct, G1_NUM_MOTORS, G1_DEFAULT_ANGLES)
    else:
        left_leg = _last_frame_1d(_extract_nested(groot_obs, "state", "left_leg"), 6, G1_DEFAULT_ANGLES[0:6])
        right_leg = _last_frame_1d(_extract_nested(groot_obs, "state", "right_leg"), 6, G1_DEFAULT_ANGLES[6:12])
        waist = _last_frame_1d(_extract_nested(groot_obs, "state", "waist"), 3, G1_DEFAULT_ANGLES[12:15])
        left_arm = _last_frame_1d(_extract_nested(groot_obs, "state", "left_arm"), 7, G1_DEFAULT_ANGLES[15:22])
        right_arm = _last_frame_1d(_extract_nested(groot_obs, "state", "right_arm"), 7, G1_DEFAULT_ANGLES[22:29])
        q_full = np.concatenate([left_leg, right_leg, waist, left_arm, right_arm]).astype(np.float32)

    dq_full = _last_frame_1d(
        _extract_nested(groot_obs, "state", "dq_full"),
        G1_NUM_MOTORS,
        np.zeros((G1_NUM_MOTORS,), dtype=np.float32),
    )
    left_hand_q = _last_frame_1d(
        _extract_nested(groot_obs, "state", "left_hand"),
        DEX3_NUM_JOINTS,
        np.zeros((DEX3_NUM_JOINTS,), dtype=np.float32),
    )
    right_hand_q = _last_frame_1d(
        _extract_nested(groot_obs, "state", "right_hand"),
        DEX3_NUM_JOINTS,
        np.zeros((DEX3_NUM_JOINTS,), dtype=np.float32),
    )
    pg_raw = _extract_nested(groot_obs, "state", "projected_gravity")
    projected_gravity = (
        _last_frame_1d(pg_raw, 3, np.array([0.0, 0.0, -1.0], dtype=np.float32))
        if pg_raw is not None
        else None
    )
    imu_raw = _extract_nested(groot_obs, "state", "imu_quat")
    if imu_raw is not None:
        imu_quat = _last_frame_1d(imu_raw, 4, np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32))
    elif projected_gravity is not None:
        imu_quat = _gravity_to_approx_quat(projected_gravity)
    else:
        imu_quat = np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32)

    ego_view = _extract_nested(groot_obs, "video", "ego_view")
    if ego_view is None:
        ego_view = groot_obs.get("camera_4_rgb")
    camera_4_rgb = _last_image_hwc(ego_view)

    ts = float(groot_obs.get("ts", time.time()))
    prompt = _extract_prompt(groot_obs, default_prompt=default_prompt)
    obs = VLAObservation(
        ts=ts,
        q_full=q_full,
        dq_full=dq_full,
        left_hand_q=left_hand_q,
        right_hand_q=right_hand_q,
        imu_quat=imu_quat,
        camera_4_rgb=camera_4_rgb,
        projected_gravity=projected_gravity,
    )
    return obs, prompt


# ==================== ZMQ PolicyServer 桥接器 ====================


class TongRobotVLAPolicyServer:
    """将用户 `TongRobotVLAPolicy` 包装为与 `DualModelRtcEngine` 兼容的 ZMQ REP 服务端。"""

    def __init__(
        self,
        policy: TongRobotVLAPolicy,
        *,
        bind_endpoint: str = "tcp://127.0.0.1:5552",
        default_prompt: str = "",
        entrypoint: str = "",
    ) -> None:
        import zmq

        self.policy = policy
        self.bind_endpoint = str(bind_endpoint)
        self.default_prompt = str(default_prompt)
        self.entrypoint = str(entrypoint)
        self._ctx = zmq.Context.instance()
        self._sock = self._ctx.socket(zmq.REP)
        self._sock.setsockopt(zmq.LINGER, 0)
        if self.bind_endpoint.startswith("ipc://"):
            ipc_path = Path(self.bind_endpoint[len("ipc://") :])
            ipc_path.parent.mkdir(parents=True, exist_ok=True)
            if ipc_path.exists():
                ipc_path.unlink()
        self._sock.bind(self.bind_endpoint)
        self.bound_endpoint = str(self._sock.getsockopt_string(zmq.LAST_ENDPOINT))
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self.request_count = 0

    def handle_get_action(
        self,
        groot_obs: dict[str, Any],
        options: Optional[dict[str, Any]] = None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        obs, prompt = groot_obs_to_vla_observation(groot_obs, default_prompt=self.default_prompt)
        raw_action = invoke_vla_step(self.policy, obs, prompt=prompt, options=options)
        token, left, right, norm_act = validate_vla_action(raw_action)
        action_dict: dict[str, Any] = {
            "action.motion_token": token[None, :, :],       # (1, T, 64) float32
            "action.left_hand_joints": left[None, :, :],    # (1, T, 7)  float32
            "action.right_hand_joints": right[None, :, :],  # (1, T, 7)  float32
        }
        info: dict[str, Any] = {}
        if norm_act is not None:
            info["normalized_action"] = norm_act[None, :, :]  # (1, T, 78) float32
        return action_dict, info

    def _serve_loop(self) -> None:
        import zmq

        poller = zmq.Poller()
        poller.register(self._sock, zmq.POLLIN)
        while not self._stop.is_set():
            events = dict(poller.poll(50))
            if self._sock not in events:
                continue
            try:
                raw = self._sock.recv()
                req = GrootMsgSerializer.from_bytes(raw)
                endpoint = req.get("endpoint") if isinstance(req, dict) else None
                if endpoint == "ping":
                    reply: Any = {
                        "status": "ok",
                        "sdk_version": SDK_VERSION,
                        "entrypoint": self.entrypoint,
                    }
                elif endpoint == "reset":
                    self.policy.reset()
                    reply = {"status": "ok"}
                elif endpoint == "get_action":
                    data = req.get("data") or {}
                    obs = data.get("observation")
                    if not isinstance(obs, dict):
                        raise ValueError("get_action requires dict 'observation'")
                    options = data.get("options")
                    self.request_count += 1
                    action_dict, info = self.handle_get_action(obs, options)
                    reply = [action_dict, info]
                else:
                    reply = {"error": f"Unknown endpoint: {endpoint}"}
            except Exception as exc:
                reply = {"error": f"{type(exc).__name__}: {exc}"}
            try:
                self._sock.send(GrootMsgSerializer.to_bytes(reply))
            except Exception:
                break

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._serve_loop, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=2.0)
        self._thread = None
        try:
            self._sock.close(linger=0)
        except Exception:
            pass


# ==================== CLI 入口 ====================


def _load_manifest(manifest_path: Optional[Path]) -> dict[str, Any]:
    if manifest_path is None or not manifest_path.is_file():
        return {}
    try:
        import yaml
    except ImportError:
        return {}
    data = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    return data if isinstance(data, dict) else {}


def main() -> None:
    parser = argparse.ArgumentParser(
        description="TeleHub B 端用户 VLA 策略加载与 GR00T ZMQ 协议桥接运行器"
    )
    parser.add_argument("--workdir", default=".", help="用户策略包解压目录（加入 sys.path）")
    parser.add_argument("--manifest", default="", help="可选 manifest.yaml 路径")
    parser.add_argument("--entrypoint", default="", help="策略入口 module:ClassName（覆盖 manifest）")
    parser.add_argument("--config-json", default="", help="传给 on_init(config) 的 JSON 覆盖配置")
    parser.add_argument(
        "--bind",
        default="tcp://127.0.0.1:5552",
        help="ZMQ REP 绑定端点（如 tcp://127.0.0.1:5552 或 ipc:///run/telehub/policy.sock）",
    )
    parser.add_argument("--default-prompt", default="", help="当请求中未携带 prompt 时的默认文本指令")
    parser.add_argument("--self-check", action="store_true", help="仅执行无头冒烟自检并输出 JSON 报告")
    parser.add_argument("--steps", type=int, default=20, help="--self-check 模式下的测试步数")
    parser.add_argument("--max-step-ms", type=float, default=200.0, help="--self-check 建议耗时上限 (ms)")
    args = parser.parse_args()

    workdir = Path(args.workdir).resolve()
    if str(workdir) not in sys.path:
        sys.path.insert(0, str(workdir))

    manifest_path = Path(args.manifest).resolve() if args.manifest else (workdir / "manifest.yaml")
    manifest = _load_manifest(manifest_path)

    entrypoint = args.entrypoint or str(manifest.get("entrypoint") or "tongrobot_vla_sdk:ExampleMyVLAPolicy")
    config: dict[str, Any] = dict(manifest.get("config") or {})
    if args.config_json:
        config.update(json.loads(args.config_json))

    policy_cls = load_policy_class(entrypoint)

    if args.self_check:
        report = run_local_self_check(
            policy_cls,
            config=config,
            steps=args.steps,
            max_step_ms=args.max_step_ms,
            prompt=args.default_prompt or str(config.get("prompt") or "pick up the box on the table"),
        )
        print(json.dumps(report, ensure_ascii=False))
        return

    if not issubclass(policy_cls, TongRobotVLAPolicy):
        raise TypeError(
            f"ZMQ PolicyServer 模式仅适用于 TongRobotVLAPolicy（模式 A），当前入口为 {entrypoint}"
        )

    policy = policy_cls()
    policy.on_init(config)
    policy.reset()

    server = TongRobotVLAPolicyServer(
        policy,
        bind_endpoint=args.bind,
        default_prompt=args.default_prompt or str(config.get("prompt") or ""),
        entrypoint=entrypoint,
    )
    server.start()
    print(
        f"[vla_policy_runner] Ready | entrypoint={entrypoint} | bind={server.bound_endpoint} | sdk=v{SDK_VERSION}",
        flush=True,
    )

    stop_event = threading.Event()

    def _on_signal(_signum: int, _frame: Any) -> None:
        stop_event.set()

    signal.signal(signal.SIGINT, _on_signal)
    signal.signal(signal.SIGTERM, _on_signal)

    try:
        while not stop_event.is_set():
            time.sleep(0.2)
    finally:
        server.stop()
        print("[vla_policy_runner] Stopped.", flush=True)


if __name__ == "__main__":
    main()
