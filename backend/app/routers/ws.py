from fastapi import APIRouter, Query, WebSocket

from ..edge_proxy import proxy_control_ws, proxy_video_ws
from ..lease_manager import lease_manager

router = APIRouter()


@router.websocket("/ws/control")
async def ws_control(websocket: WebSocket, session_id: str = Query(...)) -> None:
    if not lease_manager.is_valid(session_id):
        await websocket.close(code=4003, reason="Invalid or inactive session_id")
        return
    await websocket.accept()
    await proxy_control_ws(websocket, session_id)


@router.websocket("/ws/video")
async def ws_video(
    websocket: WebSocket,
    session_id: str = Query(...),
    cam: str = Query("camera_4"),
) -> None:
    if not lease_manager.is_valid(session_id):
        await websocket.close(code=4003, reason="Invalid or inactive session_id")
        return
    await websocket.accept()
    await proxy_video_ws(websocket, session_id, cam)
