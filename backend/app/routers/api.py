import asyncio
import json
from typing import Literal, Optional
import urllib.error
import urllib.request

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from ..auth import AuthUser, get_optional_user, require_admin, require_non_viewer
from ..config import settings
from ..control_trace import list_a_traces, read_a_trace, resolve_a_trace_path
from ..dev_container_manager import dev_container_manager
from ..edge_probe import (
    EdgeReadiness,
    fetch_edge_b_log_tail,
    fetch_edge_b_logs_list,
    reset_edge_b_real_estop,
)
from ..models import SimTier, Station, StationOpsStatus
from ..resource_manager import ResourceError, _ts, resource_manager
from ..schemas import (
    LeaseInfo,
    LeaseRequest,
    LeaseResponse,
    LeaseStatusResponse,
    SimPoolSummary,
    SimSessionCreateRequest,
    StationOpsUpdateRequest,
)
from ..station_logger import station_logger

router = APIRouter()

RestartTarget = Literal["sim_stack", "edge_executor", "sim_all"]


class StationActionRequest(BaseModel):
    client_id: Optional[str] = None


class StationRestartRequest(BaseModel):
    target: RestartTarget = "sim_all"
    client_id: Optional[str] = None


def _raise_resource_error(exc: ResourceError) -> None:
    detail: dict = {"code": exc.code, "message": exc.message}
    if exc.details:
        detail["details"] = exc.details
    raise HTTPException(status_code=exc.status_code, detail=detail)


def _post_b_supervisor_restart(station: Station, target: str) -> tuple[int, dict]:
    url = f"http://{station.edge_b_host}:{station.supervisor_port}/service/restart"
    body = json.dumps({"target": target}).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if settings.b_supervisor_token:
        headers["Authorization"] = f"Bearer {settings.b_supervisor_token}"
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=15.0) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                data = {"detail": raw}
            return resp.status, data
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            data = {"detail": raw or str(exc)}
        return exc.code, data
    except Exception as exc:
        return 502, {"code": "SUPERVISOR_UNREACHABLE", "detail": f"无法连接 B 端守护服务 ({url}): {exc}"}


def _build_station_payload(
    station: Station,
    readiness: EdgeReadiness,
    current_user: Optional[AuthUser],
) -> dict:
    lease, holder_name = resource_manager.get_active_station_lease(station.id)
    sim_verified = False
    sim_verified_at: Optional[float] = None
    if current_user is not None:
        sim_verified, sim_verified_at = resource_manager.get_sim_clearance(
            current_user.id, station.robot_model
        )
    elif lease is not None:
        sim_verified, sim_verified_at = resource_manager.get_sim_clearance(
            lease.user_id, station.robot_model
        )

    if station.ops_status == StationOpsStatus.OFFLINE or not readiness.b_online:
        status = "offline"
    elif (
        readiness.latched
        or station.ops_status in (StationOpsStatus.PENDING_RESET, StationOpsStatus.CHARGING)
    ):
        status = "maintenance"
    elif lease is not None or station.ops_status == StationOpsStatus.IN_USE:
        status = "busy"
    else:
        status = "idle"

    active_backend: Optional[str] = None
    if isinstance(readiness.active_session, dict):
        active_backend = readiness.active_session.get("backend")
    if active_backend is None and lease is not None:
        # 仅当工位租约被他人持有时标记占用；同一用户持有租约且 B 端已无活跃会话时允许重新进入（如急停复位后或从调度台分配后）
        if current_user is None or lease.user_id != current_user.id:
            active_backend = "real"

    whep_url = station.panorama_url or settings.mediamtx_panoramic_whep_url or None

    return {
        "id": station.id,
        "name": station.name,
        "robotModel": station.robot_model,
        "scene": station.scene,
        "location": station.location,
        "status": status,
        "opsStatus": station.ops_status.value,
        "holder": holder_name,
        "queue": 0,
        "host": station.orin_host,
        "edgeBHost": station.edge_b_host,
        "panorama": {
            "id": "panorama",
            "label": f"全景（{station.name}）",
            "path": "S→A",
            "transport": "webrtc" if whep_url else "ws_jpeg",
            "whepUrl": whep_url,
            "projection": "rect",
            "width": 1920 if whep_url else 640,
            "height": 1080 if whep_url else 480,
            "fps": 30 if whep_url else 10,
            "alwaysOn": True,
        },
        "robot": {
            "online": readiness.b_online,
            "fsm": (
                readiness.active_session.get("phase")
                if isinstance(readiness.active_session, dict) and readiness.active_session.get("phase")
                else ("stand" if readiness.ready else None)
            ),
        },
        "readiness": {
            "bOnline": readiness.b_online,
            "simStackReady": readiness.sim_stack_ready,
            "ready": readiness.ready,
            "latched": readiness.latched,
            "bridgeHost": readiness.bridge_host,
            "harnessEnabled": readiness.harness_enabled,
            "armTeleopSupported": readiness.arm_teleop_supported,
            "availableClips": readiness.available_clips,
            "activeBackend": active_backend,
            "checkedAt": readiness.checked_at,
            "error": readiness.error,
        },
        "allocation": {
            "holder": holder_name,
            "allocatedAt": _ts(lease.created_at) if lease else None,
            "lastActivityAt": _ts(lease.last_active_at) if lease else None,
            "idleTimeoutSec": settings.station_idle_timeout_sec,
            "simVerified": sim_verified,
            "simVerifiedAt": sim_verified_at,
        },
    }


# ==================== Layer 1: 云仿真多并发池 API ====================


@router.get("/api/sim-sessions", response_model=SimPoolSummary)
async def list_sim_sessions(
    edge_b_host: Optional[str] = Query(default=None),
    _user: Optional[AuthUser] = Depends(get_optional_user),
) -> SimPoolSummary:
    return SimPoolSummary(**resource_manager.get_sim_pool_summary(edge_b_host))


@router.get("/api/sim-sessions/{session_id}")
async def get_sim_session_detail(
    session_id: str,
    request: Request,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        sim = resource_manager.get_sim_session(session_id, user=user)
    except ResourceError as exc:
        _raise_resource_error(exc)
    if sim is None:
        raise HTTPException(status_code=404, detail={"code": "SIM_NOT_FOUND", "message": "云仿真会话不存在或已结束"})
    scheme = "wss" if request.url.scheme == "https" else "ws"
    host = request.headers.get("host", "localhost:8000")
    return {
        "session_id": sim.session_id,
        "status": sim.status.value,
        "robot_model": sim.robot_model,
        "tier": sim.tier.value,
        "policy_artifact_id": sim.policy_artifact_id,
        "scene_artifact_id": sim.scene_artifact_id,
        "dev_revision_id": sim.dev_revision_id,
        "ws_control_url": f"{scheme}://{host}/ws/control?session_id={sim.session_id}",
        "ws_video_url": f"{scheme}://{host}/ws/video?session_id={sim.session_id}",
        "panoramic_whep_url": settings.mediamtx_panoramic_whep_url or None,
        "pool": "sim",
    }


@router.post("/api/sim-sessions", response_model=LeaseResponse)
async def create_sim_session(
    req: SimSessionCreateRequest,
    request: Request,
    user: AuthUser = Depends(require_non_viewer),
) -> LeaseResponse:
    try:
        sim = resource_manager.create_sim_session(
            user=user,
            robot_model=req.robot_model,
            tier=SimTier(req.tier),
            edge_b_host=req.edge_b_host,
            policy_artifact_id=req.policy_artifact_id,
            scene_artifact_id=req.scene_artifact_id,
            dev_revision_id=req.dev_revision_id,
        )
    except ResourceError as exc:
        _raise_resource_error(exc)

    scheme = "wss" if request.url.scheme == "https" else "ws"
    host = request.headers.get("host", "localhost:8000")
    return LeaseResponse(
        session_id=sim.session_id,
        ws_control_url=f"{scheme}://{host}/ws/control?session_id={sim.session_id}",
        ws_video_url=f"{scheme}://{host}/ws/video?session_id={sim.session_id}",
        panoramic_whep_url=settings.mediamtx_panoramic_whep_url or None,
        pool="sim",
        tier=sim.tier.value,
    )


@router.delete("/api/sim-sessions/{session_id}")
async def stop_sim_session(
    session_id: str,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        released = resource_manager.end_sim_session(session_id, user=user)
    except ResourceError as exc:
        _raise_resource_error(exc)
    return {"ok": True, "released": released}


# ==================== 统一租约入口（兼容 v1.5，内部自动路由双层资源池） ====================


@router.get("/api/lease", response_model=LeaseStatusResponse)
async def get_lease(
    station_id: str = Query(default=resource_manager.DEFAULT_STATION_ID),
) -> LeaseStatusResponse:
    lease, holder_name = resource_manager.get_active_station_lease(station_id)
    active_info = (
        LeaseInfo(
            session_id=lease.session_id,
            client_id=holder_name or f"user:{lease.user_id}",
            backend="real",
            station_id=lease.station_id,
            created_at=_ts(lease.created_at) or 0.0,
        )
        if lease is not None
        else None
    )
    return LeaseStatusResponse(
        active_lease=active_info,
        panoramic_whep_url=settings.mediamtx_panoramic_whep_url or None,
        sim_pool=SimPoolSummary(**resource_manager.get_sim_pool_summary()),
    )


@router.post("/api/lease", response_model=LeaseResponse)
async def acquire_lease(
    req: LeaseRequest,
    request: Request,
    user: AuthUser = Depends(require_non_viewer),
) -> LeaseResponse:
    scheme = "wss" if request.url.scheme == "https" else "ws"
    host = request.headers.get("host", "localhost:8000")

    if req.backend == "sim":
        # Layer 1: Cloud Simulation Pool — concurrent, does NOT touch physical station mutex!
        edge_b_host = settings.edge_b_host
        robot_model = req.robot_model
        if req.station_id:
            try:
                st = resource_manager.get_station(req.station_id)
                edge_b_host = st.edge_b_host
                robot_model = st.robot_model
            except ResourceError:
                pass
        try:
            sim = resource_manager.create_sim_session(
                user=user,
                robot_model=robot_model,
                tier=SimTier(req.tier),
                edge_b_host=edge_b_host,
                policy_artifact_id=req.policy_artifact_id,
                scene_artifact_id=req.scene_artifact_id,
                dev_revision_id=req.dev_revision_id,
            )
        except ResourceError as exc:
            _raise_resource_error(exc)

        return LeaseResponse(
            session_id=sim.session_id,
            ws_control_url=f"{scheme}://{host}/ws/control?session_id={sim.session_id}",
            ws_video_url=f"{scheme}://{host}/ws/video?session_id={sim.session_id}",
            panoramic_whep_url=settings.mediamtx_panoramic_whep_url or None,
            pool="sim",
            tier=sim.tier.value,
        )

    # Layer 2: Physical Real Station Pool — strict 1:1 exclusive mutex + Sim-First gate!
    sid = req.station_id or resource_manager.DEFAULT_STATION_ID
    try:
        live_probe = None
        if req.dev_revision_id:
            # 申请真机租约时刻，实时向 B 端探测容器当前运行版本指纹，覆盖“生成链接后又改代码/换权重/重启服务”
            live_probe = await dev_container_manager.probe_revision_runtime(req.dev_revision_id)
        lease = resource_manager.acquire_real_lease(
            station_id=sid,
            user=user,
            policy_artifact_id=req.policy_artifact_id,
            dev_revision_id=req.dev_revision_id,
            live_probe=live_probe,
        )
    except ResourceError as exc:
        _raise_resource_error(exc)

    return LeaseResponse(
        session_id=lease.session_id,
        ws_control_url=f"{scheme}://{host}/ws/control?session_id={lease.session_id}",
        ws_video_url=f"{scheme}://{host}/ws/video?session_id={lease.session_id}",
        panoramic_whep_url=settings.mediamtx_panoramic_whep_url or None,
        pool="real",
        tier=None,
    )


@router.delete("/api/lease/{session_id}")
async def release_lease(
    session_id: str,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        released = resource_manager.release_by_session_id(session_id, user=user)
    except ResourceError as exc:
        _raise_resource_error(exc)
    return {"ok": True, "released": released}


# ==================== Layer 2: 物理真机工位调度 API ====================


@router.get("/v1/stations")
async def list_stations(
    refresh: Optional[int] = Query(default=0),
    user: Optional[AuthUser] = Depends(get_optional_user),
) -> dict:
    stations = resource_manager.list_stations()
    items = []
    for st in stations:
        readiness = await resource_manager.get_readiness(st, force=bool(refresh))
        items.append(_build_station_payload(st, readiness, user))
    return {
        "items": items,
        "simPool": resource_manager.get_sim_pool_summary(),
    }


@router.post("/v1/stations/{station_id}/probe")
async def probe_station(
    station_id: str,
    user: Optional[AuthUser] = Depends(get_optional_user),
) -> dict:
    try:
        st = resource_manager.get_station(station_id)
    except ResourceError as exc:
        _raise_resource_error(exc)
    readiness = await resource_manager.get_readiness(st, force=True)
    return {"station": _build_station_payload(st, readiness, user)}


@router.post("/v1/stations/{station_id}/allocate")
async def allocate_station(
    station_id: str,
    _req: StationActionRequest,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        st = resource_manager.get_station(station_id)
        readiness = await resource_manager.get_readiness(st, force=False)
        resource_manager.allocate_station(
            station_id=station_id,
            user=user,
            require_ready=True,
            readiness=readiness,
        )
        st = resource_manager.get_station(station_id)
    except ResourceError as exc:
        _raise_resource_error(exc)
    return {"ok": True, "message": f"工位已分配给 {user.username}", "station": _build_station_payload(st, readiness, user)}


@router.post("/v1/stations/{station_id}/release")
async def release_station(
    station_id: str,
    _req: StationActionRequest,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        resource_manager.release_station(station_id, user=user, reason="user_release")
        st = resource_manager.get_station(station_id)
    except ResourceError as exc:
        _raise_resource_error(exc)
    readiness = await resource_manager.get_readiness(st, force=False)
    return {"ok": True, "station": _build_station_payload(st, readiness, user)}


@router.post("/v1/stations/{station_id}/sim-verified")
async def mark_station_sim_verified(
    station_id: str,
    _req: StationActionRequest,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        st = resource_manager.get_station(station_id)
    except ResourceError as exc:
        _raise_resource_error(exc)
    resource_manager.mark_sim_verified(user, robot_model=st.robot_model)
    readiness = await resource_manager.get_readiness(st, force=False)
    return {"ok": True, "station": _build_station_payload(st, readiness, user)}


@router.post("/v1/stations/{station_id}/ops-status")
async def update_station_ops_status(
    station_id: str,
    req: StationOpsUpdateRequest,
    admin: AuthUser = Depends(require_admin),
) -> dict:
    target_status = StationOpsStatus(req.ops_status)
    try:
        st = resource_manager.update_station_ops_status(
            station_id=station_id,
            ops_status=target_status,
            admin=admin,
        )
    except ResourceError as exc:
        _raise_resource_error(exc)
    detail: Optional[str] = None
    if target_status == StationOpsStatus.READY:
        # 管理员设为 READY 时同步复位 B 端 latched 与 Orin 桥急停（无活跃会话时生效）
        ws_url = f"ws://{st.edge_b_host}:{st.edge_b_port}/control"
        ok, msg = await reset_edge_b_real_estop(ws_url=ws_url, host=st.orin_host)
        detail = msg if ok else f"运维状态已置 READY，但真机桥复位提示：{msg}"
        station_logger.info(
            "station=%s event=ops_ready_reset_estop admin=%s ok=%s detail=%s",
            station_id,
            admin.username,
            ok,
            msg,
        )
    readiness = await resource_manager.get_readiness(st, force=(target_status == StationOpsStatus.READY))
    return {"ok": True, "detail": detail, "station": _build_station_payload(st, readiness, admin)}


@router.post("/v1/stations/{station_id}/reset-estop")
async def reset_station_real_estop(
    station_id: str,
    admin: AuthUser = Depends(require_admin),
) -> dict:
    """管理员现场确认安全后，一键复位 Orin 桥急停 + 清除 B 端 latched + 工位置为 READY。"""
    try:
        st = resource_manager.get_station(station_id)
    except ResourceError as exc:
        _raise_resource_error(exc)

    ws_url = f"ws://{st.edge_b_host}:{st.edge_b_port}/control"
    ok, msg = await reset_edge_b_real_estop(ws_url=ws_url, host=st.orin_host)
    station_logger.info(
        "station=%s event=admin_reset_estop admin=%s ok=%s detail=%s",
        station_id,
        admin.username,
        ok,
        msg,
    )
    if not ok:
        raise HTTPException(
            status_code=409 if "活跃" in msg or "local" in msg.lower() else 502,
            detail={"code": "ESTOP_RESET_FAILED", "message": msg},
        )
    st = resource_manager.update_station_ops_status(
        station_id=station_id,
        ops_status=StationOpsStatus.READY,
        admin=admin,
    )
    readiness = await resource_manager.get_readiness(st, force=True)
    return {
        "ok": True,
        "detail": msg,
        "station": _build_station_payload(st, readiness, admin),
    }


@router.post("/v1/stations/{station_id}/restart")
async def restart_station_services(
    station_id: str,
    req: StationRestartRequest,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        st = resource_manager.get_station(station_id)
    except ResourceError as exc:
        _raise_resource_error(exc)

    if resource_manager.has_active_real_lease(station_id):
        station_logger.warning(
            "station=%s event=restart_denied code=REAL_SESSION_ACTIVE target=%s requester=%s",
            station_id,
            req.target,
            user.username,
        )
        raise HTTPException(
            status_code=409,
            detail={
                "code": "REAL_SESSION_ACTIVE",
                "message": "当前存在活跃真机会话，禁止重启 B 端服务",
            },
        )

    station_logger.info(
        "station=%s event=restart_requested target=%s requester=%s supervisor=http://%s:%d",
        station_id,
        req.target,
        user.username,
        st.edge_b_host,
        st.supervisor_port,
    )
    status_code, data = await asyncio.to_thread(_post_b_supervisor_restart, st, req.target)

    if status_code != 200 or not data.get("ok", True):
        detail = str(data.get("detail") or data.get("message") or f"B 端返回 HTTP {status_code}")
        code = str(data.get("code") or "RESTART_FAILED")
        station_logger.warning(
            "station=%s event=restart_failed target=%s status=%d code=%s detail=%s",
            station_id,
            req.target,
            status_code,
            code,
            detail,
        )
        raise HTTPException(
            status_code=status_code if 400 <= status_code < 600 else 502,
            detail={"code": code, "message": detail},
        )

    # 重启仿真栈/业务服务后，清理该节点上残留的云仿真会话并重新探测 B 端就绪状态
    sim_summary = resource_manager.get_sim_pool_summary(st.edge_b_host)
    for s in sim_summary["sessions"]:
        resource_manager.end_sim_session(s["session_id"])

    await asyncio.sleep(1.5)
    readiness = await resource_manager.get_readiness(st, force=True)
    station_logger.info(
        "station=%s event=restart_done target=%s ready=%s latched=%s",
        station_id,
        req.target,
        readiness.ready,
        readiness.latched,
    )
    return {
        "ok": True,
        "target": req.target,
        "detail": str(data.get("detail") or "B 端仿真服务重启指令已执行"),
        "station": _build_station_payload(st, readiness, user),
    }


_B_LOG_SOURCE_MAP = {
    "b_real": "real_sessions",
    "b_sim": "sim_sessions",
    "b_flight": "dev_live_flight",
}


def _default_edge_b_ws_url() -> str:
    stations = resource_manager.list_stations()
    if stations:
        st = stations[0]
        return f"ws://{st.edge_b_host}:{st.edge_b_port}/control"
    return settings.edge_b_control_url


@router.get("/v1/logs/control-traces")
async def list_control_traces(
    limit: int = Query(default=60, ge=1, le=200),
    user: Optional[AuthUser] = Depends(get_optional_user),
) -> dict:
    """列出 A 端发送日志 + B 端接收/调度日志 + B→C 底层飞行日志。"""
    a_files = list_a_traces(limit=limit)
    b_ws = _default_edge_b_ws_url()
    b_ok, b_files, b_err = await fetch_edge_b_logs_list(b_ws, category="all", limit=limit)
    return {
        "a_files": a_files,
        "b_files": b_files,
        "b_online": b_ok,
        "b_error": b_err,
        "b_ws_url": b_ws,
    }


@router.get("/v1/logs/control-traces/{source}/{filename}")
async def read_control_trace(
    source: str,
    filename: str,
    limit: int = Query(default=1000, ge=1, le=5000),
    stage: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=None),
    download: bool = Query(default=False),
    user: Optional[AuthUser] = Depends(get_optional_user),
):
    """读取单份控制链路日志（source: a_trace | b_real | b_sim | b_flight）。"""
    if source == "a_trace":
        if download:
            p = resolve_a_trace_path(filename)
            if p is None:
                raise HTTPException(status_code=404, detail="日志文件不存在")
            return PlainTextResponse(
                p.read_text(encoding="utf-8", errors="replace"),
                media_type="application/x-ndjson",
                headers={"Content-Disposition": f'attachment; filename="{p.name}"'},
            )
        res = read_a_trace(filename, limit=limit, stage=stage, q=q)
        if res is None:
            raise HTTPException(status_code=404, detail="日志文件不存在")
        return res

    cat = _B_LOG_SOURCE_MAP.get(source)
    if cat is None:
        raise HTTPException(status_code=400, detail=f"不支持的日志来源: {source}")

    b_ws = _default_edge_b_ws_url()
    ok, data, err = await fetch_edge_b_log_tail(
        b_ws,
        category=cat,
        filename=filename,
        limit=5000 if download else limit,
        stage=None if download else stage,
        q=None if download else q,
    )
    if not ok or data is None:
        raise HTTPException(status_code=502 if "连接" in (err or "") else 404, detail=err or "读取 B 端日志失败")

    if download:
        lines = [json.dumps(e, ensure_ascii=False) for e in (data.get("entries") or [])]
        return PlainTextResponse(
            "\n".join(lines) + ("\n" if lines else ""),
            media_type="application/x-ndjson",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )
    return {
        "source": source,
        "filename": filename,
        "total_lines": data.get("total_lines", 0),
        "matched": data.get("matched", 0),
        "truncated": data.get("truncated", False),
        "entries": data.get("entries", []),
    }
