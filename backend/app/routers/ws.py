import asyncio
from typing import Optional

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

from ..auth import resolve_user_from_token
from ..edge_proxy import proxy_control_ws, proxy_video_ws
from ..panorama import panorama
from ..resource_manager import ResourceError, resource_manager
from ..validation_manager import validation_manager

router = APIRouter()


@router.websocket("/ws/validations/{job_id}")
async def ws_validation_logs(
    websocket: WebSocket,
    job_id: str,
    token: Optional[str] = Query(default=None),
) -> None:
    raw_token = token or websocket.cookies.get("telehub_token")
    user = resolve_user_from_token(raw_token)
    job = validation_manager.get_job(job_id)
    if job is None or user is None:
        await websocket.close(code=4004, reason="Validation job not found or unauthorized")
        return
    await websocket.accept()
    job, queue = validation_manager.subscribe(job_id)
    try:
        # Replay historical logs + current status snapshot
        for log_item in list(job.logs):
            await websocket.send_json(log_item)
        await websocket.send_json(
            {
                "type": "status",
                "job_id": job.job_id,
                "status": job.status,
                "report": job.report,
                "finished_at": job.finished_at,
            }
        )
        if job.status in ("passed", "failed"):
            return
        while True:
            packet = await queue.get()
            await websocket.send_json(packet)
            if packet.get("type") == "status" and packet.get("status") in ("passed", "failed"):
                break
    except WebSocketDisconnect:
        pass
    finally:
        validation_manager.unsubscribe(job_id, queue)


@router.websocket("/ws/control")
async def ws_control(
    websocket: WebSocket,
    session_id: str = Query(...),
    token: Optional[str] = Query(default=None),
) -> None:
    raw_token = token or websocket.cookies.get("telehub_token")
    user = resolve_user_from_token(raw_token)
    ws_session = resource_manager.resolve_ws_session(session_id, user=user)
    if ws_session is None:
        await websocket.close(code=4003, reason="Invalid, unauthorized, or inactive session_id")
        return
    await websocket.accept()
    scheme = "https" if websocket.url.scheme == "wss" else "http"
    host = websocket.headers.get("host", "127.0.0.1:8000")
    await proxy_control_ws(websocket, ws_session, public_base_url=f"{scheme}://{host}")


@router.websocket("/ws/video")
async def ws_video(
    websocket: WebSocket,
    session_id: str = Query(...),
    cam: str = Query("camera_4"),
    token: Optional[str] = Query(default=None),
) -> None:
    raw_token = token or websocket.cookies.get("telehub_token")
    user = resolve_user_from_token(raw_token)
    ws_session = resource_manager.resolve_ws_session(session_id, user=user)
    if ws_session is None:
        await websocket.close(code=4003, reason="Invalid, unauthorized, or inactive session_id")
        return
    await websocket.accept()
    await proxy_video_ws(websocket, ws_session, cam)


@router.websocket("/ws/stations/{station_id}/panorama")
async def ws_panorama(websocket: WebSocket, station_id: str) -> None:
    try:
        resource_manager.get_station(station_id)
    except ResourceError:
        await websocket.close(code=1008)
        return
    await websocket.accept()
    try:
        await panorama.stream(websocket)
    except WebSocketDisconnect:
        pass
    except (OSError, EOFError, ValueError, RuntimeError, asyncio.TimeoutError):
        try:
            await websocket.close(code=1011, reason="L515 color camera unavailable")
        except Exception:
            pass
