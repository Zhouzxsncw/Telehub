from fastapi import APIRouter, HTTPException, Request

from ..config import settings
from ..lease_manager import lease_manager
from ..schemas import LeaseRequest, LeaseResponse, LeaseStatusResponse

router = APIRouter()


@router.get("/api/lease", response_model=LeaseStatusResponse)
async def get_lease() -> LeaseStatusResponse:
    return LeaseStatusResponse(
        active_lease=lease_manager.active_lease,
        panoramic_whep_url=settings.mediamtx_panoramic_whep_url or None,
    )


@router.post("/api/lease", response_model=LeaseResponse)
async def acquire_lease(req: LeaseRequest, request: Request) -> LeaseResponse:
    lease = await lease_manager.acquire(
        backend=req.backend,
        client_id=req.client_id,
        station_id=req.station_id,
    )
    if lease is None:
        cur = lease_manager.active_lease
        raise HTTPException(
            status_code=409,
            detail={
                "code": "LEASE_CONFLICT",
                "message": "当前已有活跃控制者",
                "details": {
                    "holder": cur.client_id if cur else "unknown",
                    "session_id": cur.session_id if cur else None,
                },
            },
        )

    scheme = "wss" if request.url.scheme == "https" else "ws"
    host = request.headers.get("host", "localhost:8000")
    return LeaseResponse(
        session_id=lease.session_id,
        ws_control_url=f"{scheme}://{host}/ws/control?session_id={lease.session_id}",
        ws_video_url=f"{scheme}://{host}/ws/video?session_id={lease.session_id}",
        panoramic_whep_url=settings.mediamtx_panoramic_whep_url or None,
    )


@router.delete("/api/lease/{session_id}")
async def release_lease(session_id: str) -> dict:
    released = await lease_manager.release(session_id)
    return {"ok": True, "released": released}


@router.get("/v1/stations")
async def list_stations() -> dict:
    active = lease_manager.active_lease
    busy = active is not None and active.backend == "real"
    return {
        "items": [
            {
                "id": "station-g1-01",
                "robotModel": "Unitree G1 + Dex3-1",
                "scene": "工位 A · 室内行走场",
                "location": "上海实验室",
                "status": "busy" if busy else "idle",
                "holder": active.client_id if busy and active else None,
                "queue": 0,
                "host": settings.real_orin_host,
                "panorama": {
                    "id": "panorama",
                    "label": "全景（工位 A）",
                    "path": "S→A",
                    "transport": "webrtc",
                    "projection": "rect",
                    "width": 1920,
                    "height": 1080,
                    "fps": 30,
                    "alwaysOn": True,
                },
                "robot": {"online": True, "battery": 0.86, "fsm": "stand"},
            }
        ]
    }
