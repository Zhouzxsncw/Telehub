import asyncio
import json
import logging

from fastapi import WebSocket, WebSocketDisconnect
import websockets

from .config import settings
from .lease_manager import lease_manager

logger = logging.getLogger("telehub.proxy")


async def proxy_control_ws(browser_ws: WebSocket, session_id: str) -> None:
    """
    主控通道双向透传代理（mvp_python_react.md §5.3）：
    - 原样转发 A↔B v1.2 JSON
    - 若为 connect 且 backend=="real" 且未填 host，自动注入 REAL_ORIN_HOST
    - 任一侧断开时向 B 转发 stop 并自动释放租约，防止死锁
    """
    upstream_url = settings.edge_b_control_url
    try:
        async with websockets.connect(upstream_url, max_size=262144) as edge_ws:
            async def browser_to_b() -> None:
                try:
                    while True:
                        text = await browser_ws.receive_text()
                        try:
                            msg = json.loads(text)
                            if (
                                isinstance(msg, dict)
                                and msg.get("type") == "connect"
                                and msg.get("backend") == "real"
                                and not msg.get("host")
                            ):
                                msg["host"] = settings.real_orin_host
                                text = json.dumps(msg)
                        except json.JSONDecodeError:
                            pass
                        await edge_ws.send(text)
                except WebSocketDisconnect:
                    # 浏览器断开兜底：通知 B 正常停止，随后释放租约
                    try:
                        await edge_ws.send(json.dumps({"type": "stop", "session_id": session_id}))
                    except Exception:
                        pass

            async def b_to_browser() -> None:
                try:
                    async for raw in edge_ws:
                        if isinstance(raw, bytes):
                            await browser_ws.send_bytes(raw)
                        else:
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
        logger.warning("Failed to connect upstream B control (%s): %s", upstream_url, exc)
        try:
            await browser_ws.send_text(
                json.dumps(
                    {
                        "type": "event",
                        "session_id": session_id,
                        "event": "session_stopped",
                        "ts": 0,
                        "data": {"reason": "a_link_lost", "detail": str(exc)},
                    }
                )
            )
        except Exception:
            pass
    finally:
        await lease_manager.release(session_id)
        try:
            await browser_ws.close()
        except Exception:
            pass


async def proxy_video_ws(browser_ws: WebSocket, session_id: str, cam: str = "camera_4") -> None:
    """
    视频通道纯 Binary 帧透传代理（v1.3 支持 cam=camera_4 / camera_third）：
    receive_bytes → send_bytes，零解码零序列化。
    """
    upstream_url = settings.edge_b_video_url(session_id, cam)
    try:
        async with websockets.connect(upstream_url, max_size=4 * 1024 * 1024) as edge_ws:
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
