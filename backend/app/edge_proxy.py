import asyncio
import json
import logging
import time

from fastapi import WebSocket, WebSocketDisconnect
import websockets

from .config import settings
from .control_trace import ControlTraceWriter
from .models import SessionStatus
from .resource_manager import ActiveWsSession, resource_manager

logger = logging.getLogger("telehub.proxy")


async def proxy_control_ws(
    browser_ws: WebSocket,
    ws_session: ActiveWsSession,
    public_base_url: str = "http://127.0.0.1:8000",
) -> None:
    """
    主控通道双向透传代理（支持 Layer 1 云仿真多并发 & Layer 2 真机 1:1 排他）：
    - 原样转发 A↔B v1.5/v2.0 JSON（含 switch_control / log / VLA 事件）
    - 若为 connect：自动注入工位 orin_host (real) 与服务端校验后的 runtime (VLA/WBC 策略与场景包)
    - 仿真断开时发送 stop；真机由 B 的断链保护接管
    """
    session_id = ws_session.session_id
    upstream_url = f"ws://{ws_session.edge_b_host}:{ws_session.edge_b_port}/control"
    runtime_payload = resource_manager.build_runtime_payload(
        ws_session.policy_artifact_id,
        ws_session.scene_artifact_id,
        public_base_url,
        dev_revision_id=ws_session.dev_revision_id,
    )

    if ws_session.kind == "sim":
        resource_manager.mark_sim_session_status(session_id, SessionStatus.LIVE)

    trace = ControlTraceWriter(
        session_id,
        kind=ws_session.kind,
        upstream_url=upstream_url,
        dev_revision_id=ws_session.dev_revision_id,
    )
    close_reason = "closed"

    try:
        async with websockets.connect(upstream_url, max_size=262144, proxy=None) as edge_ws:
            sent_at: dict[int, float] = {}

            async def browser_to_b() -> None:
                nonlocal close_reason
                try:
                    while True:
                        text = await browser_ws.receive_text()
                        parsed_msg = None
                        try:
                            msg = json.loads(text)
                            if isinstance(msg, dict) and msg.get("type") == "heartbeat" and isinstance(msg.get("seq"), int):
                                if len(sent_at) >= 128:
                                    sent_at.pop(next(iter(sent_at)))
                                sent_at[msg["seq"]] = time.monotonic()
                            if isinstance(msg, dict) and msg.get("session_id") not in (None, session_id):
                                continue
                            if isinstance(msg, dict) and msg.get("type") == "connect":
                                mutated = False
                                if msg.get("backend") == "real" and not msg.get("host"):
                                    msg["host"] = ws_session.orin_host or settings.real_orin_host
                                    mutated = True
                                if runtime_payload is not None:
                                    # 始终以服务端 DB 验签后的资产为准，防止前端篡改未验签 URL
                                    msg["runtime"] = runtime_payload
                                    mutated = True
                                if mutated:
                                    text = json.dumps(msg)
                            if isinstance(msg, dict):
                                parsed_msg = msg
                        except json.JSONDecodeError:
                            pass
                        if parsed_msg is not None:
                            trace.record_a_tx(parsed_msg)
                        await edge_ws.send(text)
                except WebSocketDisconnect:
                    close_reason = "browser_disconnect"
                    trace.write("browser_disconnect", kind=ws_session.kind)
                    if ws_session.kind == "sim":
                        stop_msg = {"type": "stop", "session_id": session_id}
                        trace.record_a_tx(stop_msg)
                        try:
                            await edge_ws.send(json.dumps(stop_msg))
                        except Exception:
                            pass

            async def b_to_browser() -> None:
                try:
                    async for raw in edge_ws:
                        if isinstance(raw, bytes):
                            await browser_ws.send_bytes(raw)
                        else:
                            if '"heartbeat_ack"' in raw:
                                msg = json.loads(raw)
                                if msg.get("type") == "heartbeat_ack" and msg.get("session_id") == session_id:
                                    start = sent_at.pop(msg.get("seq"), None)
                                    if start is not None:
                                        msg["a_b_rtt_ms"] = round((time.monotonic() - start) * 1000, 1)
                                        raw = json.dumps(msg)
                            elif '"type":"state"' not in raw and '"type": "state"' not in raw and '"type":"log"' not in raw and '"type": "log"' not in raw:
                                try:
                                    rx_msg = json.loads(raw)
                                    if isinstance(rx_msg, dict):
                                        trace.record_a_rx(rx_msg)
                                except Exception:
                                    pass
                            await browser_ws.send_text(raw)
                except Exception:
                    pass

            tasks = [
                asyncio.create_task(browser_to_b()),
                asyncio.create_task(b_to_browser()),
            ]
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            for t in done:
                if not t.cancelled() and t.exception():
                    logger.warning("control proxy task error: %s", t.exception())
    except Exception as exc:
        close_reason = f"upstream_error: {exc}"
        trace.write("upstream_error", detail=str(exc))
        logger.warning("Failed to connect upstream B control (%s): %s", upstream_url, exc)
        if ws_session.kind == "sim":
            resource_manager.mark_sim_session_status(session_id, SessionStatus.ERROR)
        try:
            await browser_ws.send_text(
                json.dumps(
                    {
                        "type": "event",
                        "session_id": session_id,
                        "event": "control_link_lost" if ws_session.kind == "real" else "session_stopped",
                        "ts": 0,
                        "data": {"reason": "a_link_lost", "detail": str(exc)},
                    }
                )
            )
        except Exception:
            pass
    finally:
        trace.close(close_reason)
        if ws_session.kind == "sim":
            resource_manager.end_sim_session(session_id)
        else:
            resource_manager.touch_real_lease_by_session(session_id)
        try:
            await browser_ws.close()
        except Exception:
            pass


async def proxy_video_ws(browser_ws: WebSocket, ws_session: ActiveWsSession, cam: str = "camera_4") -> None:
    """
    视频通道纯 Binary 帧透传代理（支持 cam=camera_4 / camera_third）：
    receive_bytes → send_bytes，零解码零序列化。
    """
    upstream_url = (
        f"ws://{ws_session.edge_b_host}:{ws_session.edge_b_port}/video"
        f"?session_id={ws_session.session_id}&cam={cam}"
    )
    try:
        async with websockets.connect(upstream_url, max_size=4 * 1024 * 1024, proxy=None) as edge_ws:
            async def b_to_browser() -> None:
                try:
                    async for raw in edge_ws:
                        if isinstance(raw, bytes):
                            await browser_ws.send_bytes(raw)
                        else:
                            await browser_ws.send_text(raw)
                except Exception:
                    pass

            async def watch_browser() -> None:
                try:
                    while True:
                        msg = await browser_ws.receive()
                        if msg.get("type") == "websocket.disconnect":
                            break
                except (WebSocketDisconnect, RuntimeError):
                    pass

            tasks = [
                asyncio.create_task(b_to_browser()),
                asyncio.create_task(watch_browser()),
            ]
            _, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
    except Exception as exc:
        logger.info("Upstream B /video unavailable (%s): %s", upstream_url, exc)
    finally:
        try:
            await browser_ws.close()
        except Exception:
            pass
