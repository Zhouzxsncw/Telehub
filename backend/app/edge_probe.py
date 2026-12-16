import asyncio
import json
import time
from typing import Any, Optional

from pydantic import BaseModel
import websockets

from .config import settings


class EdgeReadiness(BaseModel):
    b_online: bool = False
    sim_stack_ready: bool = False
    ready: bool = False
    latched: bool = False
    bridge_host: Optional[str] = None
    harness_enabled: Optional[bool] = None
    arm_teleop_supported: bool = False
    available_clips: list[str] = []
    active_session: Optional[dict[str, Any]] = None
    checked_at: float = 0.0
    error: Optional[str] = None


async def probe_edge_b(ws_url: Optional[str] = None, timeout_s: float = 1.5) -> EdgeReadiness:
    """
    主动探测边缘节点 B（edge-executor WS :8765/control）：
    发送 {"type": "status"}，判断 B 服务、仿真栈与急停锁存是否就绪。
    """
    now = time.time()
    url = ws_url or settings.edge_b_control_url
    try:
        async with websockets.connect(url, open_timeout=timeout_s, close_timeout=0.5, proxy=None) as ws:
            await ws.send(json.dumps({"type": "status"}))
            deadline = time.monotonic() + timeout_s
            while True:
                try:
                    raw = await asyncio.wait_for(ws.recv(), deadline - time.monotonic())
                except asyncio.TimeoutError:
                    return EdgeReadiness(b_online=True, checked_at=now, error="等待 B 端 status 响应超时")
                msg = json.loads(raw) if isinstance(raw, str) else {}
                if msg.get("type") == "status" or (
                    msg.get("type") == "event" and msg.get("event") == "busy"
                ):
                    break

            if msg.get("type") == "status":
                latched = bool(msg.get("latched", False))
                session = msg.get("session")
                harness_enabled = msg.get("harness_enabled")
                bridge_host = msg.get("bridge_host")
                clips = msg.get("available_clips")
                available_clips = clips if isinstance(clips, list) else []
                arm_supported = bool(msg.get("arm_teleop_supported", False))
                sim_stack_ready = (not latched) and (
                    harness_enabled is not None
                    or session is None
                    or (isinstance(session, dict) and session.get("backend") == "sim")
                )
                return EdgeReadiness(
                    b_online=True,
                    sim_stack_ready=sim_stack_ready,
                    ready=(not latched) and sim_stack_ready,
                    latched=latched,
                    bridge_host=str(bridge_host) if bridge_host else None,
                    harness_enabled=harness_enabled if isinstance(harness_enabled, bool) else None,
                    arm_teleop_supported=arm_supported,
                    available_clips=[str(c) for c in available_clips],
                    active_session=session if isinstance(session, dict) else None,
                    checked_at=now,
                    error="B 端处于急停锁存状态，请先复位" if latched else None,
                )

            # The other accepted reply is the exclusive-control busy event.
            data = msg.get("data") or {}
            latched = bool(data.get("latched", False))
            return EdgeReadiness(
                b_online=True,
                sim_stack_ready=not latched,
                ready=False,
                latched=latched,
                active_session={
                    "session_id": data.get("holder_session_id"),
                    "holder_remote": data.get("holder_remote"),
                },
                checked_at=now,
                error=f"B 端当前被其他连接占用 ({data.get('holder_session_id') or 'busy'})",
            )
    except Exception as exc:
        return EdgeReadiness(
            b_online=False,
            sim_stack_ready=False,
            ready=False,
            checked_at=now,
            error=f"无法连接 B 端 ({url}): {exc}",
        )


async def reset_edge_b_real_estop(
    ws_url: Optional[str] = None,
    host: Optional[str] = None,
    timeout_s: float = 12.0,
) -> tuple[bool, str]:
    """
    管理员显式复位真机急停：通过 B 端 :8765/control 无会话指令 reset_real_estop，
    清掉 Orin 桥急停锁存与 B 端 latched 状态（仅在无活跃真机会话且 Orin 为 REMOTE 态时生效）。
    """
    url = ws_url or settings.edge_b_control_url
    payload: dict[str, Any] = {"type": "reset_real_estop"}
    if host:
        payload["host"] = host
    try:
        async with websockets.connect(url, open_timeout=3.0, close_timeout=0.5, proxy=None) as ws:
            await ws.send(json.dumps(payload))
            deadline = time.monotonic() + timeout_s
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False, "等待 B 端复位真机急停响应超时"
                raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
                msg = json.loads(raw) if isinstance(raw, str) else {}
                if msg.get("type") != "event":
                    continue
                ev = msg.get("event")
                data = msg.get("data") or {}
                if ev == "estop_reset_done":
                    return True, f"已复位真机急停 ({data.get('host') or host or 'Orin'})"
                if ev in ("estop_reset_failed", "bridge_unreachable", "bad_message"):
                    return False, str(data.get("detail") or f"B 端拒绝复位 ({ev})")
    except Exception as exc:
        return False, f"连接 B 端复位真机急停失败 ({url}): {exc}"


async def fetch_edge_b_logs_list(
    ws_url: Optional[str] = None,
    *,
    category: str = "all",
    limit: int = 60,
    timeout_s: float = 4.0,
) -> tuple[bool, list[dict[str, Any]], Optional[str]]:
    """查询 B 端日志列表（real_sessions / sim_sessions / dev_live_flight）。"""
    url = ws_url or settings.edge_b_control_url
    try:
        async with websockets.connect(url, open_timeout=2.5, close_timeout=0.5, max_size=4 * 1024 * 1024, proxy=None) as ws:
            await ws.send(json.dumps({"type": "logs_list", "category": category, "limit": limit}))
            deadline = time.monotonic() + timeout_s
            while True:
                rem = deadline - time.monotonic()
                if rem <= 0:
                    return False, [], "等待 B 端 logs_list 超时"
                raw = await asyncio.wait_for(ws.recv(), timeout=rem)
                msg = json.loads(raw) if isinstance(raw, str) else {}
                if msg.get("type") == "logs_list":
                    files = msg.get("files")
                    return True, files if isinstance(files, list) else [], None
                if msg.get("type") == "event" and msg.get("event") in ("bad_message", "logs_error"):
                    data = msg.get("data") or {}
                    return False, [], str(data.get("detail") or msg.get("event"))
    except Exception as exc:
        return False, [], f"连接 B 端读取日志列表失败: {exc}"


async def fetch_edge_b_log_tail(
    ws_url: Optional[str] = None,
    *,
    category: str,
    filename: str,
    limit: int = 1000,
    stage: Optional[str] = None,
    q: Optional[str] = None,
    timeout_s: float = 6.0,
) -> tuple[bool, Optional[dict[str, Any]], Optional[str]]:
    """读取 B 端单个 JSONL 日志内容（支持 stage 与关键词过滤）。"""
    url = ws_url or settings.edge_b_control_url
    try:
        async with websockets.connect(url, open_timeout=2.5, close_timeout=0.5, max_size=8 * 1024 * 1024, proxy=None) as ws:
            payload: dict[str, Any] = {
                "type": "logs_tail",
                "category": category,
                "filename": filename,
                "limit": limit,
            }
            if stage:
                payload["stage"] = stage
            if q:
                payload["q"] = q
            await ws.send(json.dumps(payload))
            deadline = time.monotonic() + timeout_s
            while True:
                rem = deadline - time.monotonic()
                if rem <= 0:
                    return False, None, "等待 B 端 logs_tail 超时"
                raw = await asyncio.wait_for(ws.recv(), timeout=rem)
                msg = json.loads(raw) if isinstance(raw, str) else {}
                if msg.get("type") == "logs_tail":
                    return True, msg, None
                if msg.get("type") == "event" and msg.get("event") in ("bad_message", "logs_error"):
                    data = msg.get("data") or {}
                    return False, None, str(data.get("detail") or msg.get("event"))
    except Exception as exc:
        return False, None, f"连接 B 端读取日志失败: {exc}"
