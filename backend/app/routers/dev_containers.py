"""
TeleHub v2.1 云端开发容器管理 API 与 `/dev-proxy/{container_id}/*` 鉴权反向代理（HTTP + WebSocket）
"""

from __future__ import annotations

import asyncio
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
import httpx
from pydantic import BaseModel
import websockets

from ..auth import AuthUser, get_current_user, require_non_viewer, resolve_user_from_token
from ..dev_container_manager import dev_container_manager
from ..resource_manager import ResourceError
from .artifacts import _policy_to_dict

router = APIRouter()

_HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
}


class DevContainerCreateRequest(BaseModel):
    name: str = ""
    robot_model: str = "g1_dex3"
    base_image_id: str = "tongrobot/base:py310-torch2.4-cu121"
    gpu_enabled: bool = False


class DevFreezeRequest(BaseModel):
    artifact_name: str
    version: str = "v1.0.0"
    policy_mode: str = "vla_with_sonic"
    entrypoint: str = "main:ExampleMyVLAPolicy"
    scene_artifact_id: Optional[int] = None
    steps: int = 50


def _raise_err(exc: ResourceError) -> None:
    raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message})


@router.get("/api/dev-containers")
async def list_dev_containers(user: AuthUser = Depends(get_current_user)) -> dict:
    items = await dev_container_manager.list_containers(user)
    return {"items": items}


@router.post("/api/dev-containers")
async def create_dev_container(
    req: DevContainerCreateRequest,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        container = await dev_container_manager.create_and_start(
            user=user,
            name=req.name,
            robot_model=req.robot_model,
            base_image_id=req.base_image_id,
            gpu_enabled=req.gpu_enabled,
        )
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "container": container}


@router.post("/api/dev-containers/{container_id}/start")
async def resume_dev_container(
    container_id: str,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        container = await dev_container_manager.resume_container(container_id, user)
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "container": container}


@router.post("/api/dev-containers/{container_id}/stop")
async def stop_dev_container(
    container_id: str,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        container = await dev_container_manager.stop_container(container_id, user, destroy_volume=False)
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "container": container}


@router.delete("/api/dev-containers/{container_id}")
async def destroy_dev_container(
    container_id: str,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        container = await dev_container_manager.stop_container(container_id, user, destroy_volume=True)
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "container": container}


@router.post("/api/dev-containers/{container_id}/freeze")
async def freeze_dev_container(
    container_id: str,
    req: DevFreezeRequest,
    request: Request,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    scheme = request.url.scheme or "http"
    host = request.headers.get("host", "localhost:8000")
    base_http = f"{scheme}://{host}"
    try:
        art, job = await dev_container_manager.freeze_and_validate(
            container_id=container_id,
            user=user,
            artifact_name=req.artifact_name,
            version=req.version,
            policy_mode=req.policy_mode,
            entrypoint=req.entrypoint,
            scene_artifact_id=req.scene_artifact_id,
            steps=req.steps,
            public_base_url=base_http,
        )
    except ResourceError as exc:
        _raise_err(exc)

    ws_scheme = "wss" if scheme == "https" else "ws"
    return {
        "ok": True,
        "policy": _policy_to_dict(art, user.username),
        "job_id": job.job_id,
        "status": job.status,
        "ws_log_url": f"{ws_scheme}://{host}/ws/validations/{job.job_id}",
    }


# ==================== 鉴权反向代理：/dev-proxy/{container_id}/* ====================


async def _proxy_http(container_id: str, subpath: str, request: Request, user: AuthUser) -> Response:
    try:
        edge_b_host, ide_port = dev_container_manager.resolve_proxy_target(container_id, user)
    except ResourceError as exc:
        _raise_err(exc)

    target_path = f"/{subpath.lstrip('/')}" if subpath else "/"
    query = request.url.query
    upstream_url = f"http://{edge_b_host}:{ide_port}{target_path}" + (f"?{query}" if query else "")

    fwd_headers = {
        k: v for k, v in request.headers.items() if k.lower() not in _HOP_BY_HOP_HEADERS and k.lower() != "cookie"
    }
    fwd_headers["X-Forwarded-Prefix"] = f"/dev-proxy/{container_id}"
    body = await request.body()

    try:
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=False, trust_env=False) as client:
            upstream_resp = await client.request(
                method=request.method,
                url=upstream_url,
                headers=fwd_headers,
                content=body if body else None,
            )
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail={"code": "IDE_UNREACHABLE", "message": f"无法连接开发容器 IDE ({edge_b_host}:{ide_port})：{exc}"},
        )

    resp_headers: dict[str, str] = {}
    for k, v in upstream_resp.headers.items():
        kl = k.lower()
        if kl in _HOP_BY_HOP_HEADERS or kl in ("x-frame-options", "content-encoding"):
            continue
        if kl == "location" and v.startswith("/"):
            resp_headers[k] = f"/dev-proxy/{container_id}{v}"
        else:
            resp_headers[k] = v

    return Response(
        content=upstream_resp.content,
        status_code=upstream_resp.status_code,
        headers=resp_headers,
        media_type=upstream_resp.headers.get("content-type"),
    )


@router.api_route(
    "/dev-proxy/{container_id}",
    methods=["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"],
)
async def dev_proxy_root(
    container_id: str,
    request: Request,
    user: AuthUser = Depends(get_current_user),
) -> Response:
    return await _proxy_http(container_id, "", request, user)


@router.api_route(
    "/dev-proxy/{container_id}/{subpath:path}",
    methods=["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"],
)
async def dev_proxy_path(
    container_id: str,
    subpath: str,
    request: Request,
    user: AuthUser = Depends(get_current_user),
) -> Response:
    return await _proxy_http(container_id, subpath, request, user)


@router.websocket("/dev-proxy/{container_id}/{subpath:path}")
async def dev_proxy_ws(websocket: WebSocket, container_id: str, subpath: str) -> None:
    raw_token = websocket.query_params.get("token") or websocket.cookies.get("telehub_token")
    user = resolve_user_from_token(raw_token)
    if user is None:
        await websocket.close(code=4001, reason="Unauthorized")
        return
    try:
        edge_b_host, ide_port = dev_container_manager.resolve_proxy_target(container_id, user)
    except ResourceError:
        await websocket.close(code=4003, reason="Forbidden or container not running")
        return

    await websocket.accept()
    target_path = f"/{subpath.lstrip('/')}" if subpath else "/"
    query = websocket.url.query
    upstream_url = f"ws://{edge_b_host}:{ide_port}{target_path}" + (f"?{query}" if query else "")

    try:
        async with websockets.connect(upstream_url, max_size=4 * 1024 * 1024, proxy=None) as up_ws:
            async def c2u() -> None:
                try:
                    while True:
                        msg = await websocket.receive()
                        if msg.get("type") == "websocket.disconnect":
                            break
                        if msg.get("text") is not None:
                            await up_ws.send(msg["text"])
                        elif msg.get("bytes") is not None:
                            await up_ws.send(msg["bytes"])
                except (WebSocketDisconnect, RuntimeError):
                    pass

            async def u2c() -> None:
                try:
                    async for raw in up_ws:
                        if isinstance(raw, bytes):
                            await websocket.send_bytes(raw)
                        else:
                            await websocket.send_text(raw)
                except Exception:
                    pass

            tasks = [asyncio.create_task(c2u()), asyncio.create_task(u2c())]
            _, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
    except Exception:
        pass
    finally:
        try:
            await websocket.close()
        except Exception:
            pass
