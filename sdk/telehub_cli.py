#!/usr/bin/env python3
"""
TeleHub 云端开发容器统一 CLI 与策略推理服务（dev_live 模式）

目录规范（默认工作区 /workspace）：
  /workspace/
  ├── code/                  # 用户适配代码（main.py, manifest.yaml, tongrobot_vla_sdk.py）
  ├── models/                # 大模型权重（20 GB+，自动生成轻量 .model_manifest.json，不重复读盘）
  └── scene/                 # 可选：自定义纯环境 scene.xml（也可通过 --scene room_vla 用平台预置场景）

3 条核心命令（免输密码，自动读取容器注入的 TELEHUB_API_URL / TELEHUB_CONTAINER_ID / TELEHUB_DEV_TOKEN）：
  1. telehub check [--steps 10] [--scene room_vla]
       在容器 GPU 上本地加载模型并自检（维度 / 无 NaN / 延迟 / 显存），向 Platform A 提交 check-report。
  2. telehub sim [--scene room_vla] [--port 6000]
       在容器内启动单实例策略推理服务（支持 Pick+Place 双槽位常驻），申请云仿真会话并打印直达链接。
  3. telehub real [--station station-g1-01]
       预检当前运行实例与云仿真验收版本一致后，打印真机选工位链接（网页申请租约时由 B 端实时二次核验）。

辅助命令：
  telehub status   # 查看本地指纹、运行中的策略服务与 A 端最新验收状态
  telehub stop     # 停止容器内策略推理服务，释放 GPU 显存
"""

from __future__ import annotations

import argparse
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib
import inspect
import json
import math
import os
from pathlib import Path
import signal
import subprocess
import sys
import threading
import time
from typing import Any, Optional
import urllib.error
import urllib.request
from uuid import uuid4

try:
    import numpy as np  # type: ignore
except ImportError:
    np = None  # type: ignore


def _require_numpy():
    if np is None:
        raise RuntimeError("未安装 numpy，请先执行 `pip install numpy` 后重试")
    return np

DEFAULT_WORKSPACE = Path(os.environ.get("TELEHUB_WORKSPACE", "/workspace"))
CODE_EXTS = {".py", ".yaml", ".yml", ".json", ".toml", ".txt", ".cfg", ".ini", ".xml"}
SKIP_DIRS = {"__pycache__", ".git", ".pytest_cache", ".mypy_cache", "node_modules", ".venv", "venv"}
MODEL_MANIFEST_NAME = ".model_manifest.json"
STATE_FILE_NAME = ".telehub_state.json"
PID_FILE_NAME = ".telehub_server.pid"


# ==================== 1. 轻量级全量版本指纹（不重读 20 GB 权重） ====================


def _sha256_file_full(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _fast_weight_fingerprint(path: Path, size: int) -> str:
    """对超大权重文件取 首4MiB + 中4MiB + 尾4MiB + 文件字节数 做 SHA256，10GB 文件仅耗时 ~15ms。"""
    sample = 4 * 1024 * 1024
    h = hashlib.sha256()
    h.update(f"size:{size}:".encode("ascii"))
    with path.open("rb") as fh:
        if size <= sample * 3:
            while True:
                buf = fh.read(1024 * 1024)
                if not buf:
                    break
                h.update(buf)
        else:
            h.update(fh.read(sample))
            fh.seek(max(0, size // 2 - sample // 2))
            h.update(fh.read(sample))
            fh.seek(max(0, size - sample))
            h.update(fh.read(sample))
    return h.hexdigest()


def compute_code_sha256(code_dir: Path) -> str:
    """计算 /workspace/code 下全部代码与配置文件的确定性 SHA256（<10ms）。"""
    if not code_dir.is_dir():
        return "empty_code_dir"
    entries: list[tuple[str, str]] = []
    for root, dirs, files in os.walk(code_dir):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("."))
        for fname in sorted(files):
            if fname.startswith("."):
                continue
            p = Path(root) / fname
            if p.suffix.lower() not in CODE_EXTS:
                continue
            rel = p.relative_to(code_dir).as_posix()
            entries.append((rel, _sha256_file_full(p)))
    h = hashlib.sha256()
    for rel, digest in entries:
        h.update(f"{rel}:{digest}\n".encode("utf-8"))
    return h.hexdigest()


def compute_model_version(models_dir: Path, *, allow_write_manifest: bool = True) -> tuple[str, dict[str, Any]]:
    """
    计算 /workspace/models 的轻量版本标识：
    - 首次遇到新/改动文件时计算快速采样指纹并缓存至 .model_manifest.json；
    - 后续仅比对 relpath + size + mtime_ns，绝不重读 20 GB 权重（<2ms）。
    """
    if not models_dir.is_dir():
        return "none", {"files": {}, "total_bytes": 0}

    manifest_path = models_dir / MODEL_MANIFEST_NAME
    cached_files: dict[str, dict[str, Any]] = {}
    if manifest_path.is_file():
        try:
            raw = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and isinstance(raw.get("files"), dict):
                cached_files = raw["files"]
        except Exception:
            cached_files = {}

    new_files: dict[str, dict[str, Any]] = {}
    dirty = False
    total_bytes = 0

    for root, dirs, files in os.walk(models_dir):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("."))
        for fname in sorted(files):
            if fname.startswith(".") or fname == MODEL_MANIFEST_NAME:
                continue
            p = Path(root) / fname
            if not p.is_file():
                continue
            st = p.stat()
            rel = p.relative_to(models_dir).as_posix()
            size = int(st.st_size)
            mtime_ns = int(st.st_mtime_ns)
            total_bytes += size
            prev = cached_files.get(rel)
            if prev and prev.get("size") == size and prev.get("mtime_ns") == mtime_ns and prev.get("fp"):
                fp = str(prev["fp"])
            else:
                fp = _fast_weight_fingerprint(p, size)
                dirty = True
            new_files[rel] = {"size": size, "mtime_ns": mtime_ns, "fp": fp}

    if len(new_files) != len(cached_files):
        dirty = True

    if not new_files:
        return "none", {"files": {}, "total_bytes": 0}

    h = hashlib.sha256()
    for rel in sorted(new_files.keys()):
        meta = new_files[rel]
        h.update(f"{rel}:{meta['size']}:{meta['fp']}\n".encode("utf-8"))
    version_id = f"mv1:{h.hexdigest()[:16]}"

    manifest_obj = {
        "version": version_id,
        "total_bytes": total_bytes,
        "file_count": len(new_files),
        "updated_at": time.time(),
        "files": new_files,
    }
    if dirty and allow_write_manifest:
        try:
            tmp = manifest_path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(manifest_obj, indent=2, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, manifest_path)
        except OSError:
            pass
    return version_id, manifest_obj


def compute_env_hash() -> str:
    """计算当前 Python 环境的 pip freeze 哈希，用于检测依赖环境变动。"""
    try:
        out = subprocess.check_output(
            [sys.executable, "-m", "pip", "list", "--format=freeze"],
            stderr=subprocess.DEVNULL,
            timeout=10.0,
            text=True,
        )
        lines = sorted(line.strip() for line in out.splitlines() if line.strip())
        payload = f"py:{sys.version_info.major}.{sys.version_info.minor}\n" + "\n".join(lines)
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]
    except Exception:
        return f"py{sys.version_info.major}.{sys.version_info.minor}-unknown"


def resolve_scene_version(workspace: Path, manifest: dict[str, Any], cli_scene: Optional[str]) -> str:
    if cli_scene and cli_scene.strip():
        return cli_scene.strip()
    scene_dir = workspace / "scene"
    if scene_dir.is_dir() and any(scene_dir.glob("*.xml")):
        return f"scene:{compute_code_sha256(scene_dir)[:12]}"
    return str(manifest.get("scene_version") or manifest.get("scene") or "default").strip()


# ==================== 2. Manifest 读取与策略加载 ====================


def load_manifest(code_dir: Path) -> dict[str, Any]:
    for name in ("manifest.yaml", "manifest.yml", "manifest.json"):
        p = code_dir / name
        if p.is_file():
            text = p.read_text(encoding="utf-8")
            if p.suffix.lower() == ".json":
                data = json.loads(text)
            else:
                try:
                    import yaml  # type: ignore

                    data = yaml.safe_load(text) or {}
                except ImportError:
                    # 极简 YAML 兜底解析（仅键值）
                    data = {}
                    for raw in text.splitlines():
                        line = raw.split("#", 1)[0].strip()
                        if ":" in line and not line.startswith("-"):
                            k, v = line.split(":", 1)
                            data[k.strip()] = v.strip().strip("'\"")
            if isinstance(data, dict):
                return data
    return {}


def load_policy_instance(code_dir: Path, entrypoint: str, config: dict[str, Any]) -> Any:
    if ":" not in entrypoint:
        raise ValueError(f"entrypoint 必须为 module:ClassName 格式，当前为: {entrypoint!r}")
    mod_name, cls_name = entrypoint.split(":", 1)
    code_str = str(code_dir.resolve())
    if code_str not in sys.path:
        sys.path.insert(0, code_str)
    # 同时把 sdk/ 目录加入路径（兼容本机开发测试）
    cli_dir = str(Path(__file__).resolve().parent)
    if cli_dir not in sys.path:
        sys.path.insert(0, cli_dir)

    mod = importlib.import_module(mod_name)
    cls = getattr(mod, cls_name)
    inst = cls()
    inst.on_init(dict(config))
    inst.reset()
    return inst


def _build_dummy_obs(step_idx: int = 0) -> Any:
    from tongrobot_vla_sdk import VLAObservation

    return VLAObservation(
        ts=time.time(),
        q_full=np.zeros(29, dtype=np.float32),
        dq_full=np.zeros(29, dtype=np.float32),
        left_hand_q=np.zeros(7, dtype=np.float32),
        right_hand_q=np.zeros(7, dtype=np.float32),
        imu_quat=np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32),
        camera_4_rgb=np.full((480, 640, 3), (step_idx * 11) % 255, dtype=np.uint8),
    )


def _validate_and_serialize_action(policy_mode: str, action: Any) -> dict[str, Any]:
    if policy_mode == "custom_wbc":
        q_des = np.asarray(action.q_des, dtype=np.float32).reshape(-1)
        kp = np.asarray(action.kp, dtype=np.float32).reshape(-1)
        kd = np.asarray(action.kd, dtype=np.float32).reshape(-1)
        if q_des.shape != (29,) or kp.shape != (29,) or kd.shape != (29,):
            raise ValueError(f"WBCAction 维度错误：期望 29，实际 q_des={q_des.shape}, kp={kp.shape}, kd={kd.shape}")
        if not (np.all(np.isfinite(q_des)) and np.all(np.isfinite(kp)) and np.all(np.isfinite(kd))):
            raise ValueError("WBCAction 包含 NaN 或 Inf")
        out: dict[str, Any] = {"q_des": q_des.tolist(), "kp": kp.tolist(), "kd": kd.tolist()}
        if getattr(action, "left_hand_joints", None) is not None:
            out["left_hand_joints"] = np.asarray(action.left_hand_joints, dtype=np.float32).reshape(7).tolist()
        if getattr(action, "right_hand_joints", None) is not None:
            out["right_hand_joints"] = np.asarray(action.right_hand_joints, dtype=np.float32).reshape(7).tolist()
        return out

    token = np.asarray(action.motion_token, dtype=np.float32)
    lh = np.asarray(action.left_hand_joints, dtype=np.float32)
    rh = np.asarray(action.right_hand_joints, dtype=np.float32)
    if token.ndim == 3 and token.shape[0] == 1:
        token = token[0]
    if lh.ndim == 3 and lh.shape[0] == 1:
        lh = lh[0]
    if rh.ndim == 3 and rh.shape[0] == 1:
        rh = rh[0]
    if token.ndim == 1:
        if token.shape != (64,) or lh.shape != (7,) or rh.shape != (7,):
            raise ValueError(f"VLAAction 单步维度错误：token={token.shape}, lh={lh.shape}, rh={rh.shape}")
    elif token.ndim == 2:
        t = token.shape[0]
        if token.shape != (t, 64) or lh.shape != (t, 7) or rh.shape != (t, 7):
            raise ValueError(f"VLAAction Chunk 维度错误：token={token.shape}, lh={lh.shape}, rh={rh.shape}")
    else:
        raise ValueError(f"VLAAction motion_token 维数非法：{token.shape}")

    if not (np.all(np.isfinite(token)) and np.all(np.isfinite(lh)) and np.all(np.isfinite(rh))):
        raise ValueError("VLAAction 包含 NaN 或 Inf")
    max_abs = float(np.max(np.abs(token)))
    if max_abs > 1.25 + 1e-4:
        raise ValueError(f"motion_token 越界：max|x|={max_abs:.4f} > 1.25")

    res: dict[str, Any] = {
        "motion_token": token.tolist(),
        "left_hand_joints": lh.tolist(),
        "right_hand_joints": rh.tolist(),
    }
    norm_act = getattr(action, "normalized_action", None)
    if norm_act is not None:
        arr = np.asarray(norm_act, dtype=np.float32)
        if np.all(np.isfinite(arr)):
            res["normalized_action"] = arr.tolist()
    return res


def _call_step(policy: Any, policy_mode: str, obs: Any, prompt: str, cmd_vel: tuple[float, float, float], options: Optional[dict]) -> Any:
    if policy_mode == "custom_wbc":
        return policy.step(obs, cmd_vel)
    sig = inspect.signature(policy.step)
    if len(sig.parameters) >= 3:
        return policy.step(obs, prompt, options)
    return policy.step(obs, prompt)


def _gpu_mem_mb() -> Optional[float]:
    try:
        import torch  # type: ignore

        if torch.cuda.is_available():
            return round(torch.cuda.memory_allocated() / (1024 * 1024), 1)
    except Exception:
        pass
    return None


# ==================== 3. Platform A HTTP 通信 ====================


def _api_config(args: argparse.Namespace) -> tuple[str, str, str]:
    api_url = (getattr(args, "api_url", None) or os.environ.get("TELEHUB_API_URL") or "").strip().rstrip("/")
    cid = (getattr(args, "container_id", None) or os.environ.get("TELEHUB_CONTAINER_ID") or "").strip()
    token = (getattr(args, "dev_token", None) or os.environ.get("TELEHUB_DEV_TOKEN") or "").strip()
    return api_url, cid, token


def _api_request(
    method: str,
    api_url: str,
    path: str,
    dev_token: str,
    payload: Optional[dict[str, Any]] = None,
    timeout_s: float = 15.0,
) -> dict[str, Any]:
    url = f"{api_url}{path}"
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {"X-TeleHub-Dev-Token": dev_token}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            err_obj = json.loads(body)
            detail = err_obj.get("detail", err_obj)
            msg = detail.get("message", str(detail)) if isinstance(detail, dict) else str(detail)
        except Exception:
            msg = body or str(exc)
        raise RuntimeError(f"HTTP {exc.code}: {msg}") from exc


def _load_state(workspace: Path) -> dict[str, Any]:
    p = workspace / STATE_FILE_NAME
    if p.is_file():
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def _save_state(workspace: Path, state: dict[str, Any]) -> None:
    p = workspace / STATE_FILE_NAME
    try:
        p.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass


def _stop_existing_server(workspace: Path) -> bool:
    pid_path = workspace / PID_FILE_NAME
    if not pid_path.is_file():
        return False
    try:
        pid = int(pid_path.read_text(encoding="utf-8").strip())
    except Exception:
        pid_path.unlink(missing_ok=True)
        return False
    stopped = False
    try:
        os.kill(pid, signal.SIGTERM)
        for _ in range(30):
            time.sleep(0.1)
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                stopped = True
                break
        if not stopped:
            os.kill(pid, signal.SIGKILL)
            stopped = True
    except ProcessLookupError:
        stopped = True
    except PermissionError:
        pass
    pid_path.unlink(missing_ok=True)
    return stopped


def _probe_local_health(port: int, timeout_s: float = 1.5) -> Optional[dict[str, Any]]:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=timeout_s) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


# ==================== 4. 策略推理服务（供 B 端 dev_live 直连与实时指纹探测） ====================


def _run_serve_loop(args: argparse.Namespace) -> int:
    workspace = Path(args.workspace).resolve()
    code_dir = workspace / "code"
    models_dir = workspace / "models"
    manifest = load_manifest(code_dir)

    policy_mode = str(args.policy_mode or manifest.get("policy_mode") or "vla_with_sonic")
    entrypoint = str(args.entrypoint or manifest.get("entrypoint") or "main:ExampleMyVLAPolicy")
    slots = manifest.get("slots") if isinstance(manifest.get("slots"), dict) else {}
    scene_version = resolve_scene_version(workspace, manifest, args.scene)
    port = int(args.port or os.environ.get("TELEHUB_POLICY_PORT") or 6000)
    instance_id = str(args.instance_id or f"inst_{uuid4().hex[:12]}")
    container_id = str(os.environ.get("TELEHUB_CONTAINER_ID") or "local_dev")
    config = manifest.get("config") if isinstance(manifest.get("config"), dict) else {}
    config = {**config, "models_dir": str(models_dir), "slots": slots}

    boot_code_sha = compute_code_sha256(code_dir)
    boot_model_ver, _ = compute_model_version(models_dir, allow_write_manifest=True)
    boot_env_hash = compute_env_hash()

    # 限制 OpenMP/MKL 线程数，防止容器内多线程并发时触发 `libgomp: Thread creation failed`
    os.environ.setdefault("OMP_NUM_THREADS", "4")
    os.environ.setdefault("MKL_NUM_THREADS", "4")
    os.environ.setdefault("OPENBLAS_NUM_THREADS", "4")

    print(f"[telehub-serve] Loading {entrypoint} (mode={policy_mode}, instance={instance_id}) ...", flush=True)
    policy = load_policy_instance(code_dir, entrypoint, config)
    infer_lock = threading.Lock()

    # 启动前预热 2 步（触发 CUDA / FlashAttention JIT 编译），避免首个线上 /step 冷启动超时
    try:
        _require_numpy()
        policy.reset()
        slot_keys = list(slots.keys()) if slots else ["1"]
        for wi in range(2):
            sk = slot_keys[wi % len(slot_keys)]
            sprompt = str((slots.get(sk) or {}).get("prompt") or "warmup") if slots else "warmup"
            _t0 = time.perf_counter()
            _act = _call_step(policy, policy_mode, _build_dummy_obs(wi), sprompt, (0.0, 0.0, 0.0), {"slot": sk})
            _validate_and_serialize_action(policy_mode, _act)
            print(
                f"[telehub-serve] Warmup step {wi + 1}/2 (slot={sk}): {(time.perf_counter() - _t0) * 1000:.1f} ms",
                flush=True,
            )
        policy.reset()
    except Exception as exc:
        print(f"[telehub-serve] Warmup skipped/warning: {exc}", flush=True)

    started_at = time.time()

    def _current_health() -> dict[str, Any]:
        # 每次 /health 实时检查 code_sha256 (<10ms) 与 model_version (stat-only <2ms)，
        # 覆盖“不重启服务直接改代码或替换权重文件”的篡改场景！
        live_code_sha = compute_code_sha256(code_dir)
        live_model_ver, _ = compute_model_version(models_dir, allow_write_manifest=False)
        return {
            "healthy": True,
            "container_id": container_id,
            "service_instance_id": instance_id,
            "code_sha256": live_code_sha,
            "boot_code_sha256": boot_code_sha,
            "model_version": live_model_ver,
            "boot_model_version": boot_model_ver,
            "env_hash": boot_env_hash,
            "policy_mode": policy_mode,
            "entrypoint": entrypoint,
            "slots": slots,
            "scene_version": scene_version,
            "pid": os.getpid(),
            "started_at": started_at,
            "gpu_mem_mb": _gpu_mem_mb(),
        }

    class _Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def _send_json(self, obj: dict[str, Any], code: int = 200) -> None:
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            try:
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def log_message(self, format: str, *a: Any) -> None:
            return

        def do_GET(self) -> None:
            if self.path.startswith("/health"):
                self._send_json(_current_health())
                return
            self._send_json({"error": "not_found"}, 404)

        def do_POST(self) -> None:
            n = int(self.headers.get("Content-Length", 0) or 0)
            raw = self.rfile.read(n) if n > 0 else b"{}"
            try:
                body = json.loads(raw.decode("utf-8") or "{}")
            except Exception as exc:
                self._send_json({"ok": False, "error": f"bad_json: {exc}"}, 400)
                return

            if self.path.startswith("/reset"):
                with infer_lock:
                    policy.reset()
                self._send_json({"ok": True})
                return

            if self.path.startswith("/step"):
                try:
                    _require_numpy()
                    from tongrobot_vla_sdk import VLAObservation

                    obs_src = body.get("obs") if isinstance(body.get("obs"), dict) else body
                    img = None
                    if obs_src.get("camera_4_jpeg_b64"):
                        import cv2  # type: ignore

                        jpg = base64.b64decode(obs_src["camera_4_jpeg_b64"])
                        bgr = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
                        img = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB) if bgr is not None else None
                    elif obs_src.get("camera_4_rgb_shape") and obs_src.get("camera_4_rgb_b64"):
                        shape = tuple(int(x) for x in obs_src["camera_4_rgb_shape"])
                        img = np.frombuffer(base64.b64decode(obs_src["camera_4_rgb_b64"]), dtype=np.uint8).reshape(shape)
                    if img is None:
                        img = np.zeros((480, 640, 3), dtype=np.uint8)

                    pg_raw = obs_src.get("projected_gravity")
                    obs = VLAObservation(
                        ts=float(obs_src.get("ts") or time.time()),
                        q_full=np.asarray(obs_src.get("q_full") or [0.0] * 29, dtype=np.float32).reshape(29),
                        dq_full=np.asarray(obs_src.get("dq_full") or [0.0] * 29, dtype=np.float32).reshape(29),
                        left_hand_q=np.asarray(obs_src.get("left_hand_q") or [0.0] * 7, dtype=np.float32).reshape(7),
                        right_hand_q=np.asarray(obs_src.get("right_hand_q") or [0.0] * 7, dtype=np.float32).reshape(7),
                        imu_quat=np.asarray(obs_src.get("imu_quat") or [1.0, 0.0, 0.0, 0.0], dtype=np.float32).reshape(4),
                        camera_4_rgb=img,
                        projected_gravity=(
                            np.asarray(pg_raw, dtype=np.float32).reshape(3) if pg_raw is not None else None
                        ),
                    )
                    prompt = str(body.get("prompt") or "")
                    slot = body.get("slot")
                    options = body.get("options") if isinstance(body.get("options"), dict) else {}
                    if slot is not None:
                        options = {**options, "slot": slot}
                    cmd_vel_raw = body.get("cmd_vel") or [0.0, 0.0, 0.0]
                    cmd_vel = (float(cmd_vel_raw[0]), float(cmd_vel_raw[1]), float(cmd_vel_raw[2]))

                    t0 = time.perf_counter()
                    with infer_lock:
                        act = _call_step(policy, policy_mode, obs, prompt, cmd_vel, options)
                    infer_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                    serialized = _validate_and_serialize_action(policy_mode, act)
                    self._send_json(
                        {
                            "ok": True,
                            "policy_mode": policy_mode,
                            "slot": slot,
                            "latency_ms": infer_ms,
                            "infer_ms": infer_ms,
                            "action": serialized,
                            **serialized,
                        }
                    )
                except Exception as exc:
                    self._send_json({"ok": False, "error": str(exc)}, 500)
                return

            self._send_json({"error": "not_found"}, 404)

    class _Server(ThreadingHTTPServer):
        allow_reuse_address = True
        daemon_threads = True

    srv = _Server(("0.0.0.0", port), _Handler)
    (workspace / PID_FILE_NAME).write_text(str(os.getpid()), encoding="utf-8")

    def _on_sig(_signum: int, _frame: Any) -> None:
        threading.Thread(target=srv.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _on_sig)
    signal.signal(signal.SIGINT, _on_sig)

    print(f"[telehub-serve] Ready on http://0.0.0.0:{port}/health (instance={instance_id})", flush=True)
    try:
        srv.serve_forever()
    finally:
        srv.server_close()
        pid_path = workspace / PID_FILE_NAME
        if pid_path.is_file() and pid_path.read_text(encoding="utf-8").strip() == str(os.getpid()):
            pid_path.unlink(missing_ok=True)
    return 0


# ==================== 5. CLI 子命令：check / sim / real / status / stop ====================


def cmd_check(args: argparse.Namespace) -> int:
    workspace = Path(args.workspace).resolve()
    code_dir = workspace / "code"
    models_dir = workspace / "models"
    if not code_dir.is_dir():
        print(f"✗ 未找到代码目录：{code_dir}（请将 main.py、manifest.yaml 放入 /workspace/code/）", file=sys.stderr)
        return 1

    manifest = load_manifest(code_dir)
    policy_mode = str(args.policy_mode or manifest.get("policy_mode") or "vla_with_sonic")
    entrypoint = str(args.entrypoint or manifest.get("entrypoint") or "main:ExampleMyVLAPolicy")
    slots = manifest.get("slots") if isinstance(manifest.get("slots"), dict) else {}
    scene_version = resolve_scene_version(workspace, manifest, args.scene)
    port = int(args.port or os.environ.get("TELEHUB_POLICY_PORT") or 6000)
    config = manifest.get("config") if isinstance(manifest.get("config"), dict) else {}
    config = {**config, "models_dir": str(models_dir), "slots": slots}

    print(f"▶ [1/3] 计算代码 / 模型 / 环境指纹（不重读 20 GB 权重）...")
    t_fp = time.perf_counter()
    code_sha = compute_code_sha256(code_dir)
    model_ver, model_meta = compute_model_version(models_dir, allow_write_manifest=True)
    env_hash = compute_env_hash()
    print(
        f"  code_sha256={code_sha[:12]}  model_version={model_ver} ({model_meta.get('file_count', 0)} files)  "
        f"env_hash={env_hash[:12]}  scene={scene_version}  ({(time.perf_counter()-t_fp)*1000:.0f} ms)"
    )

    print(f"▶ [2/3] 加载策略 {entrypoint} (mode={policy_mode}) 并执行 {args.steps} 步推理自检...")
    latencies: list[float] = []
    passed = False
    error_detail = ""
    try:
        t_init = time.perf_counter()
        policy = load_policy_instance(code_dir, entrypoint, config)
        init_ms = round((time.perf_counter() - t_init) * 1000.0, 1)

        prompts_to_test: list[tuple[Optional[str], str]] = []
        if slots:
            for slot_key, meta in slots.items():
                p_text = str(meta.get("prompt") or "") if isinstance(meta, dict) else ""
                prompts_to_test.append((str(slot_key), p_text))
        else:
            prompts_to_test.append((None, str(config.get("prompt") or "Pick up the cookie box.")))

        for i in range(max(1, int(args.steps))):
            slot_key, p_text = prompts_to_test[i % len(prompts_to_test)]
            obs = _build_dummy_obs(i)
            opts = {"slot": slot_key} if slot_key is not None else None
            t0 = time.perf_counter()
            act = _call_step(policy, policy_mode, obs, p_text, (0.3, 0.0, 0.0), opts)
            dt_ms = (time.perf_counter() - t0) * 1000.0
            _validate_and_serialize_action(policy_mode, act)
            latencies.append(dt_ms)

        avg_ms = round(sum(latencies) / len(latencies), 2)
        p95_ms = round(sorted(latencies)[min(len(latencies) - 1, int(math.ceil(0.95 * len(latencies))) - 1)], 2)
        if avg_ms > float(args.max_avg_ms):
            raise RuntimeError(f"平均单步耗时 {avg_ms} ms 超过红线 {args.max_avg_ms} ms")
        passed = True
        report = {
            "passed": True,
            "steps_completed": len(latencies),
            "init_ms": init_ms,
            "avg_step_ms": avg_ms,
            "p95_step_ms": p95_ms,
            "gpu_mem_mb": _gpu_mem_mb(),
            "detail": f"自检通过（{len(latencies)} 步，avg={avg_ms} ms，p95={p95_ms} ms）",
        }
        print(f"  ✓ {report['detail']}  gpu_mem={report['gpu_mem_mb']} MiB")
    except Exception as exc:
        error_detail = str(exc)
        report = {
            "passed": False,
            "steps_completed": len(latencies),
            "detail": f"自检失败：{error_detail}",
        }
        print(f"  ✗ {report['detail']}", file=sys.stderr)

    api_url, cid, token = _api_config(args)
    if api_url and cid and token:
        print(f"▶ [3/3] 上报自检报告至 Platform A ({api_url})...")
        try:
            resp = _api_request(
                "POST",
                api_url,
                f"/api/dev-containers/{cid}/check-report",
                token,
                payload={
                    "policy_mode": policy_mode,
                    "entrypoint": entrypoint,
                    "code_sha256": code_sha,
                    "model_version": model_ver,
                    "env_hash": env_hash,
                    "scene_version": scene_version,
                    "slots": slots,
                    "service_port": port,
                    "check_passed": passed,
                    "check_report": report,
                },
            )
            rev = resp.get("revision", {})
            state = _load_state(workspace)
            state["last_revision_id"] = rev.get("id")
            state["code_sha256"] = code_sha
            state["model_version"] = model_ver
            state["env_hash"] = env_hash
            state["scene_version"] = scene_version
            _save_state(workspace, state)
            print(f"  ✓ 已登记独立运行版本 revision_id={rev.get('id')} (check_passed={rev.get('check_passed')})")
        except Exception as exc:
            print(f"  ✗ 上报 Platform A 失败：{exc}", file=sys.stderr)
            return 2
    else:
        print("  ℹ 未检测到 TELEHUB_API_URL / TELEHUB_CONTAINER_ID / TELEHUB_DEV_TOKEN，已跳过平台登记（纯本地自检模式）。")

    if passed:
        print("\n✅ 自检通过！下一步运行：`telehub sim`（或 `telehub sim --scene room_vla`）启动云仿真测试。")
        return 0
    return 1


def cmd_sim(args: argparse.Namespace) -> int:
    workspace = Path(args.workspace).resolve()
    code_dir = workspace / "code"
    models_dir = workspace / "models"
    manifest = load_manifest(code_dir)

    policy_mode = str(args.policy_mode or manifest.get("policy_mode") or "vla_with_sonic")
    entrypoint = str(args.entrypoint or manifest.get("entrypoint") or "main:ExampleMyVLAPolicy")
    slots = manifest.get("slots") if isinstance(manifest.get("slots"), dict) else {}
    scene_version = resolve_scene_version(workspace, manifest, args.scene)
    port = int(args.port or os.environ.get("TELEHUB_POLICY_PORT") or 6000)

    api_url, cid, token = _api_config(args)
    if not (api_url and cid and token):
        print("✗ 缺少环境变量 TELEHUB_API_URL / TELEHUB_CONTAINER_ID / TELEHUB_DEV_TOKEN", file=sys.stderr)
        return 1

    # 1. 清理旧策略进程，防止显存重复占用
    if _stop_existing_server(workspace):
        print("▶ 已清理旧策略推理进程，释放显存。")

    instance_id = f"inst_{uuid4().hex[:12]}"
    log_path = workspace / ".telehub_server.log"
    serve_cmd = [
        sys.executable,
        str(Path(__file__).resolve()),
        "--workspace",
        str(workspace),
        "_serve",
        "--policy-mode",
        policy_mode,
        "--entrypoint",
        entrypoint,
        "--scene",
        scene_version,
        "--port",
        str(port),
        "--instance-id",
        instance_id,
    ]

    print(f"▶ 启动容器内策略服务 :{port} (instance={instance_id}，日志: {log_path})...")
    with log_path.open("wb") as log_fh:
        proc = subprocess.Popen(serve_cmd, stdout=log_fh, stderr=subprocess.STDOUT, start_new_session=True)

    health: Optional[dict[str, Any]] = None
    deadline = time.monotonic() + float(args.boot_timeout)
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            tail = log_path.read_text(encoding="utf-8", errors="replace")[-1500:]
            print(f"✗ 策略服务启动失败 (exit={proc.returncode})：\n{tail}", file=sys.stderr)
            return 1
        h = _probe_local_health(port, timeout_s=1.0)
        if h and h.get("healthy") and h.get("service_instance_id") == instance_id:
            health = h
            break
        time.sleep(0.4)

    if health is None:
        print(f"✗ 等待策略服务就绪超时 ({args.boot_timeout}s)，请检查日志：{log_path}", file=sys.stderr)
        return 1

    print(f"  ✓ 策略服务已就绪 (pid={health.get('pid')}, gpu_mem={health.get('gpu_mem_mb')} MiB)")

    state = _load_state(workspace)
    try:
        resp = _api_request(
            "POST",
            api_url,
            f"/api/dev-containers/{cid}/launch-sim",
            token,
            payload={
                "service_instance_id": instance_id,
                "code_sha256": health["code_sha256"],
                "model_version": health["model_version"],
                "env_hash": health["env_hash"],
                "policy_mode": policy_mode,
                "entrypoint": entrypoint,
                "scene_version": scene_version,
                "slots": slots,
                "service_port": port,
                "revision_id": args.revision_id or state.get("last_revision_id"),
                "web_base_url": os.environ.get("TELEHUB_WEB_URL") or None,
            },
        )
    except Exception as exc:
        print(f"✗ 申请云仿真会话失败：{exc}", file=sys.stderr)
        return 1

    rev = resp.get("revision", {})
    state["last_revision_id"] = rev.get("id")
    state["last_sim_session_id"] = resp.get("session_id")
    state["last_service_instance_id"] = instance_id
    _save_state(workspace, state)

    print("\n============================================================")
    print("✅ 云仿真会话已就绪（免选工位，直连容器策略服务）！")
    print(f"   Revision : {rev.get('id')}  (instance={instance_id})")
    print(f"   Session  : {resp.get('session_id')}")
    print(f"   👉 打开云仿真界面: {resp.get('sim_url')}")
    print("============================================================")
    print("提示：在网页完成抓取/放置测试并点击「确认仿真通过」后，保持本策略服务运行，直接执行 `telehub real`。")
    return 0


def cmd_real(args: argparse.Namespace) -> int:
    workspace = Path(args.workspace).resolve()
    port = int(args.port or os.environ.get("TELEHUB_POLICY_PORT") or 6000)
    api_url, cid, token = _api_config(args)
    if not (api_url and cid and token):
        print("✗ 缺少环境变量 TELEHUB_API_URL / TELEHUB_CONTAINER_ID / TELEHUB_DEV_TOKEN", file=sys.stderr)
        return 1

    health = _probe_local_health(port, timeout_s=2.0)
    if not health or not health.get("healthy"):
        print(
            f"✗ 未检测到容器内正在运行的策略服务 (:{port})。\n"
            "  请先运行 `telehub sim` 启动策略服务并完成云仿真交互验收，保持同一实例运行后再执行 `telehub real`。",
            file=sys.stderr,
        )
        return 1

    state = _load_state(workspace)
    try:
        resp = _api_request(
            "POST",
            api_url,
            f"/api/dev-containers/{cid}/launch-real",
            token,
            payload={
                "service_instance_id": health["service_instance_id"],
                "code_sha256": health["code_sha256"],
                "model_version": health["model_version"],
                "env_hash": health["env_hash"],
                "policy_mode": health["policy_mode"],
                "scene_version": health["scene_version"],
                "revision_id": args.revision_id or state.get("last_revision_id"),
                "station_id": args.station or None,
                "web_base_url": os.environ.get("TELEHUB_WEB_URL") or None,
            },
        )
    except Exception as exc:
        print(f"✗ 真机预检未通过：{exc}", file=sys.stderr)
        return 1

    rev = resp.get("revision", {})
    print("\n============================================================")
    print("✅ 真机准入预检通过！请在浏览器选择空闲物理工位：")
    print(f"   Revision : {rev.get('id')}  (instance={health['service_instance_id']})")
    print(f"   👉 打开真机工位页: {resp.get('real_url')}")
    print("============================================================")
    print("⚠️  注意：请勿修改代码、替换权重或重启本策略服务；点击占用工位时平台将实时向 B 端二次核验指纹。")
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    workspace = Path(args.workspace).resolve()
    port = int(args.port or os.environ.get("TELEHUB_POLICY_PORT") or 6000)
    code_sha = compute_code_sha256(workspace / "code")
    model_ver, model_meta = compute_model_version(workspace / "models", allow_write_manifest=False)
    health = _probe_local_health(port, timeout_s=1.0)
    state = _load_state(workspace)
    print(json.dumps(
        {
            "workspace": str(workspace),
            "code_sha256": code_sha,
            "model_version": model_ver,
            "model_files": model_meta.get("file_count", 0),
            "local_server": health or {"healthy": False},
            "last_state": state,
        },
        indent=2,
        ensure_ascii=False,
    ))
    return 0


def cmd_stop(args: argparse.Namespace) -> int:
    workspace = Path(args.workspace).resolve()
    if _stop_existing_server(workspace):
        print("✓ 已停止容器内策略推理服务并释放显存。")
    else:
        print("ℹ 当前没有运行中的策略推理服务。")
    return 0


# ==================== 5. 20 GB+ 分片断点续传接收服务 (telehub upload-server) ====================


UPLOAD_PID_FILE_NAME = ".telehub_upload.pid"


def _safe_workspace_path(workspace: Path, rel_path: str) -> tuple[str, Path]:
    clean = (rel_path or "").strip().replace("\\", "/").lstrip("/")
    if not clean:
        raise ValueError("目标路径不能为空")
    parts = [p for p in clean.split("/") if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts):
        raise ValueError(f"非法路径（禁止路径穿越）：{rel_path}")
    resolved = (workspace / "/".join(parts)).resolve()
    ws_resolved = workspace.resolve()
    if resolved != ws_resolved and ws_resolved not in resolved.parents:
        raise ValueError(f"目标路径越界：{rel_path}")
    return "/".join(parts), resolved


def _safe_extract_archive(archive_path: Path, dest_dir: Path) -> int:
    import tarfile
    import zipfile

    dest_resolved = dest_dir.resolve()
    dest_resolved.mkdir(parents=True, exist_ok=True)
    name_low = archive_path.name.lower()
    count = 0

    if name_low.endswith(".zip"):
        with zipfile.ZipFile(archive_path, "r") as zf:
            for info in zf.infolist():
                target = (dest_resolved / info.filename).resolve()
                if target != dest_resolved and dest_resolved not in target.parents:
                    raise ValueError(f"压缩包包含越界路径：{info.filename}")
                zf.extract(info, dest_resolved)
                if not info.is_dir():
                    count += 1
        return count

    if name_low.endswith((".tar.gz", ".tgz", ".tar")):
        mode = "r:gz" if name_low.endswith((".tar.gz", ".tgz")) else "r:"
        with tarfile.open(archive_path, mode) as tf:
            for member in tf.getmembers():
                if member.issym() or member.islnk():
                    # Allow relative symlinks only if resolved target stays inside dest_resolved
                    link_target = (dest_resolved / Path(member.name).parent / member.linkname).resolve()
                    if link_target != dest_resolved and dest_resolved not in link_target.parents:
                        raise ValueError(f"压缩包包含越界软链：{member.name} -> {member.linkname}")
                target = (dest_resolved / member.name).resolve()
                if target != dest_resolved and dest_resolved not in target.parents:
                    raise ValueError(f"压缩包包含越界路径：{member.name}")
                tf.extract(member, dest_resolved)
                if member.isfile():
                    count += 1
        return count

    raise ValueError(f"不支持自动解压的文件格式：{archive_path.name}（仅支持 .tar.gz / .tgz / .tar / .zip）")


def _run_upload_server_loop(workspace: Path, port: int) -> int:
    import shutil
    from urllib.parse import parse_qs, urlsplit

    workspace.mkdir(parents=True, exist_ok=True)
    file_locks: dict[str, threading.Lock] = {}
    locks_guard = threading.Lock()

    def _get_lock(key: str) -> threading.Lock:
        with locks_guard:
            lk = file_locks.get(key)
            if lk is None:
                lk = threading.Lock()
                file_locks[key] = lk
            return lk

    class _UploadHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def _send_json(self, obj: dict[str, Any], status: int = 200) -> None:
            raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            parsed = urlsplit(self.path)
            qs = parse_qs(parsed.query)
            if parsed.path.rstrip("/") == "/health":
                usage = shutil.disk_usage(workspace)
                self._send_json(
                    {
                        "ok": True,
                        "workspace": str(workspace),
                        "port": port,
                        "free_bytes": int(usage.free),
                        "free_gb": round(usage.free / (1024**3), 2),
                        "total_gb": round(usage.total / (1024**3), 2),
                    }
                )
                return

            if parsed.path.rstrip("/") == "/stat":
                rel_raw = (qs.get("path") or [""])[0]
                try:
                    rel, target = _safe_workspace_path(workspace, rel_raw)
                except ValueError as exc:
                    self._send_json({"ok": False, "error": str(exc)}, 400)
                    return
                part_path = Path(f"{target}.part")
                if part_path.is_file():
                    self._send_json(
                        {
                            "ok": True,
                            "path": rel,
                            "exists": True,
                            "complete": False,
                            "part_size": int(part_path.stat().st_size),
                            "size": int(target.stat().st_size) if target.is_file() else 0,
                        }
                    )
                    return
                if target.is_file():
                    sz = int(target.stat().st_size)
                    self._send_json(
                        {
                            "ok": True,
                            "path": rel,
                            "exists": True,
                            "complete": True,
                            "part_size": 0,
                            "size": sz,
                        }
                    )
                    return
                self._send_json({"ok": True, "path": rel, "exists": False, "complete": False, "part_size": 0, "size": 0})
                return

            self._send_json({"ok": False, "error": "not_found"}, 404)

        def do_PUT(self) -> None:
            parsed = urlsplit(self.path)
            if parsed.path.rstrip("/") != "/upload-chunk":
                self._send_json({"ok": False, "error": "not_found"}, 404)
                return
            qs = parse_qs(parsed.query)
            rel_raw = (qs.get("path") or [""])[0]
            try:
                rel, target = _safe_workspace_path(workspace, rel_raw)
                offset = max(0, int((qs.get("offset") or ["0"])[0]))
                total = max(0, int((qs.get("total") or ["0"])[0]))
            except (ValueError, TypeError) as exc:
                self._send_json({"ok": False, "error": f"invalid params: {exc}"}, 400)
                return

            content_len = int(self.headers.get("Content-Length") or 0)
            target.parent.mkdir(parents=True, exist_ok=True)
            part_path = Path(f"{target}.part")

            try:
                with _get_lock(rel):
                    if offset == 0:
                        fh = part_path.open("wb")
                    else:
                        if not part_path.is_file():
                            part_path.touch()
                        fh = part_path.open("r+b")
                    written = 0
                    try:
                        fh.seek(offset)
                        remaining = content_len
                        while remaining > 0:
                            buf = self.rfile.read(min(1024 * 1024, remaining))
                            if not buf:
                                break
                            fh.write(buf)
                            written += len(buf)
                            remaining -= len(buf)
                        fh.flush()
                    finally:
                        fh.close()

                    next_offset = offset + written
                    completed = bool(total > 0 and next_offset >= total)
                    if completed:
                        os.replace(part_path, target)

                self._send_json(
                    {
                        "ok": True,
                        "path": rel,
                        "offset": offset,
                        "written": written,
                        "next_offset": next_offset,
                        "total": total,
                        "completed": completed,
                    }
                )
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)

        def do_POST(self) -> None:
            parsed = urlsplit(self.path)
            if parsed.path.rstrip("/") != "/extract":
                self._send_json({"ok": False, "error": "not_found"}, 404)
                return
            n = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(n) if n > 0 else b"{}"
            try:
                body = json.loads(raw.decode("utf-8") or "{}")
                rel, archive_path = _safe_workspace_path(workspace, str(body.get("path") or ""))
                dest_raw = str(body.get("dest") or ".").strip()
                if dest_raw in ("", ".", "/"):
                    dest_rel, dest_dir = ".", workspace.resolve()
                else:
                    dest_rel, dest_dir = _safe_workspace_path(workspace, dest_raw)
                remove_after = bool(body.get("remove_after", False))
            except Exception as exc:
                self._send_json({"ok": False, "error": f"invalid request: {exc}"}, 400)
                return

            if not archive_path.is_file():
                self._send_json({"ok": False, "error": f"文件不存在：{rel}"}, 404)
                return

            try:
                t0 = time.perf_counter()
                extracted = _safe_extract_archive(archive_path, dest_dir)
                elapsed_s = round(time.perf_counter() - t0, 2)
                if remove_after:
                    archive_path.unlink(missing_ok=True)
                self._send_json(
                    {
                        "ok": True,
                        "path": rel,
                        "dest": dest_rel,
                        "extracted_files": extracted,
                        "elapsed_s": elapsed_s,
                        "removed_archive": remove_after,
                    }
                )
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)

    class _UploadHTTPServer(ThreadingHTTPServer):
        allow_reuse_address = True
        daemon_threads = True

    srv = _UploadHTTPServer(("0.0.0.0", port), _UploadHandler)
    (workspace / UPLOAD_PID_FILE_NAME).write_text(str(os.getpid()), encoding="utf-8")

    def _on_sig(_signum: int, _frame: Any) -> None:
        threading.Thread(target=srv.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _on_sig)
    signal.signal(signal.SIGINT, _on_sig)

    print(f"[telehub-upload] Streaming chunk receiver ready on http://0.0.0.0:{port}/health (workspace={workspace})", flush=True)
    try:
        srv.serve_forever()
    finally:
        srv.server_close()
        (workspace / UPLOAD_PID_FILE_NAME).unlink(missing_ok=True)
    return 0


def cmd_upload_server(args: argparse.Namespace) -> int:
    workspace = Path(args.workspace).resolve()
    port = int(args.port or 6001)

    if getattr(args, "stop", False):
        pid_file = workspace / UPLOAD_PID_FILE_NAME
        if pid_file.is_file():
            try:
                pid = int(pid_file.read_text(encoding="utf-8").strip())
                os.kill(pid, signal.SIGTERM)
                pid_file.unlink(missing_ok=True)
                print(f"✓ 已停止分片上传服务 (pid={pid})。")
                return 0
            except Exception:
                pid_file.unlink(missing_ok=True)
        print("ℹ 当前未运行分片上传服务。")
        return 0

    if getattr(args, "daemon", False):
        # 若已在运行则直接返回
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1.0) as r:
                info = json.loads(r.read().decode("utf-8"))
                if info.get("ok"):
                    print(f"✓ 分片上传服务已在运行 (:{port}，可用空间 {info.get('free_gb')} GB)。")
                    return 0
        except Exception:
            pass
        log_path = workspace / ".telehub_upload.log"
        cmd = [
            sys.executable,
            str(Path(__file__).resolve()),
            "--workspace",
            str(workspace),
            "upload-server",
            "--port",
            str(port),
        ]
        with log_path.open("wb") as log_fh:
            proc = subprocess.Popen(cmd, stdout=log_fh, stderr=subprocess.STDOUT, start_new_session=True)
        deadline = time.monotonic() + 8.0
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                print(f"✗ 分片上传服务启动失败：{log_path.read_text(encoding='utf-8', errors='replace')[-500:]}", file=sys.stderr)
                return 1
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1.0) as r:
                    info = json.loads(r.read().decode("utf-8"))
                    if info.get("ok"):
                        print(f"✓ 分片上传服务已后台启动 (pid={proc.pid}, :{port}, 可用空间 {info.get('free_gb')} GB)。")
                        return 0
            except Exception:
                time.sleep(0.2)
        print("✗ 等待分片上传服务就绪超时。", file=sys.stderr)
        return 1

    return _run_upload_server_loop(workspace, port)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="telehub", description="TeleHub 开发容器统一自检 / 仿真 / 真机 CLI")
    p.add_argument("--workspace", default=str(DEFAULT_WORKSPACE), help="工作区根目录（默认 /workspace）")
    p.add_argument("--api-url", default="", help="覆盖 TELEHUB_API_URL")
    p.add_argument("--container-id", default="", help="覆盖 TELEHUB_CONTAINER_ID")
    p.add_argument("--dev-token", default="", help="覆盖 TELEHUB_DEV_TOKEN")
    sub = p.add_subparsers(dest="command", required=True)

    p_check = sub.add_parser("check", help="在容器内加载模型并做契约/推理自检，向平台上报 check-report")
    p_check.add_argument("--steps", type=int, default=10)
    p_check.add_argument("--max-avg-ms", type=float, default=200.0)
    p_check.add_argument("--policy-mode", default="")
    p_check.add_argument("--entrypoint", default="")
    p_check.add_argument("--scene", default="")
    p_check.add_argument("--port", type=int, default=6000)
    p_check.set_defaults(func=cmd_check)

    p_sim = sub.add_parser("sim", help="启动容器策略服务并申请云仿真会话，输出网页直达链接")
    p_sim.add_argument("--policy-mode", default="")
    p_sim.add_argument("--entrypoint", default="")
    p_sim.add_argument("--scene", default="")
    p_sim.add_argument("--port", type=int, default=6000)
    p_sim.add_argument("--revision-id", default="")
    p_sim.add_argument("--boot-timeout", type=float, default=180.0)
    p_sim.set_defaults(func=cmd_sim)

    p_real = sub.add_parser("real", help="预检当前策略实例已过仿真，输出真机选工位网页链接")
    p_real.add_argument("--station", default="", help="可选：指定物理工位 ID（如 station-g1-01）")
    p_real.add_argument("--port", type=int, default=6000)
    p_real.add_argument("--revision-id", default="")
    p_real.set_defaults(func=cmd_real)

    p_status = sub.add_parser("status", help="查看当前代码/模型指纹与策略服务运行状态")
    p_status.add_argument("--port", type=int, default=6000)
    p_status.set_defaults(func=cmd_status)

    p_stop = sub.add_parser("stop", help="停止容器内策略推理服务并释放显存")
    p_stop.set_defaults(func=cmd_stop)

    p_up = sub.add_parser("upload-server", help="启动 20 GB+ 分片断点续传接收服务 (默认端口 6001)")
    p_up.add_argument("--port", type=int, default=6001)
    p_up.add_argument("--daemon", action="store_true", help="后台常驻运行")
    p_up.add_argument("--stop", action="store_true", help="停止后台上传服务")
    p_up.set_defaults(func=cmd_upload_server)

    p_serve = sub.add_parser("_serve", help=argparse.SUPPRESS)
    p_serve.add_argument("--policy-mode", default="vla_with_sonic")
    p_serve.add_argument("--entrypoint", default="main:ExampleMyVLAPolicy")
    p_serve.add_argument("--scene", default="default")
    p_serve.add_argument("--port", type=int, default=6000)
    p_serve.add_argument("--instance-id", default="")
    p_serve.set_defaults(func=_run_serve_loop)

    return p


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
