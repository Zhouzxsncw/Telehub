"""
TeleHub v2.2 云端开发容器管理 API、Nginx `auth_request` 鉴权端点与全流式 `/dev-env/{container_id}/*` 反代
- 支持 20 GB+ VLA 权重零内存缓冲流式传输（FastAPI StreamingResponse + Nginx auth_request 双模一步到位）
- 统一经 B 端单网关 (:8770) `/dev-env/<container_id>/*` 转发并注入 `X-TeleHub-Dev-Token`
- 保留 `/dev-proxy/{container_id}/*` 别名兼容旧链接
"""

from __future__ import annotations

import asyncio
import re
from typing import AsyncIterator, Optional
from urllib.parse import parse_qs, urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import RedirectResponse, StreamingResponse
import httpx
from pydantic import BaseModel
from starlette.background import BackgroundTask
import websockets

from ..auth import AuthUser, get_current_user, require_non_viewer, resolve_user_from_token
from ..dev_container_manager import DevProxyTarget, dev_container_manager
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

_DEV_URI_RE = re.compile(r"^/(?:dev-env|dev-proxy)/([a-zA-Z0-9_-]+)(?:/|$)")


class DevContainerCreateRequest(BaseModel):
    name: str = ""
    robot_model: str = "g1_dex3"
    base_image_id: str = "mvp/g1-dev-base:1.0"
    gpu_enabled: bool = True


class DevCheckReportRequest(BaseModel):
    policy_mode: str = "vla_with_sonic"
    entrypoint: str = "main:ExampleMyVLAPolicy"
    code_sha256: str
    model_version: str = "none"
    env_hash: str = "unknown"
    scene_version: str = "default"
    slots: Optional[dict] = None
    service_port: int = 6000
    service_instance_id: Optional[str] = None
    check_passed: bool = True
    check_report: Optional[dict] = None


class DevLaunchSimRequest(BaseModel):
    service_instance_id: str
    code_sha256: str
    model_version: str = "none"
    env_hash: str = "unknown"
    policy_mode: str = "vla_with_sonic"
    entrypoint: str = "main:ExampleMyVLAPolicy"
    scene_version: str = "default"
    slots: Optional[dict] = None
    service_port: int = 6000
    revision_id: Optional[str] = None
    web_base_url: Optional[str] = None


class DevLaunchRealRequest(BaseModel):
    service_instance_id: str
    code_sha256: str
    model_version: str = "none"
    env_hash: str = "unknown"
    policy_mode: str = "vla_with_sonic"
    scene_version: Optional[str] = None
    revision_id: Optional[str] = None
    station_id: Optional[str] = None
    web_base_url: Optional[str] = None


class DevRevisionSimVerifyRequest(BaseModel):
    sim_session_id: Optional[str] = None


class DevFreezeRequest(BaseModel):
    artifact_name: str
    version: str = "v1.0.0"
    policy_mode: str = "vla_with_sonic"
    entrypoint: str = "main:ExampleMyVLAPolicy"
    scene_artifact_id: Optional[int] = None
    steps: int = 50


def _raise_err(exc: ResourceError) -> None:
    raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message})


def _extract_user_for_proxy(request: Request, original_uri: Optional[str] = None) -> AuthUser:
    raw: Optional[str] = None
    auth_hdr = request.headers.get("authorization", "")
    if auth_hdr.lower().startswith("bearer "):
        raw = auth_hdr[7:].strip()
    if not raw:
        raw = request.query_params.get("token")
    if not raw and original_uri:
        qs = parse_qs(urlsplit(original_uri).query)
        vals = qs.get("token")
        if vals:
            raw = vals[0]
    if not raw:
        raw = request.cookies.get("telehub_token")
    user = resolve_user_from_token(raw)
    if user is None:
        raise HTTPException(status_code=401, detail={"code": "UNAUTHORIZED", "message": "请先登录 TeleHub"})
    return user


def _resolve_cli_or_user(container_id: str, request: Request) -> AuthUser:
    """支持容器内 CLI 通过 X-TeleHub-Dev-Token 免密鉴权，或浏览器用户通过 Bearer/Cookie 鉴权。"""
    dev_tok = request.headers.get("x-telehub-dev-token") or ""
    if dev_tok.strip():
        try:
            return dev_container_manager.verify_dev_token(container_id, dev_tok)
        except ResourceError as exc:
            _raise_err(exc)
    return _extract_user_for_proxy(request)


def _public_api_url(request: Request) -> str:
    scheme = "https" if request.url.scheme == "https" else "http"
    host = request.headers.get("host", "127.0.0.1:8000")
    return f"{scheme}://{host}"


# ==================== REST 管理 API ====================


@router.get("/api/dev-containers")
async def list_dev_containers(user: AuthUser = Depends(get_current_user)) -> dict:
    items, quota = await dev_container_manager.list_containers(user)
    return {"items": items, "quota": quota}


@router.post("/api/dev-containers")
async def create_dev_container(
    req: DevContainerCreateRequest,
    request: Request,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        container = await dev_container_manager.create_and_start(
            user=user,
            name=req.name,
            robot_model=req.robot_model,
            base_image_id=req.base_image_id,
            gpu_enabled=req.gpu_enabled,
            api_public_url=_public_api_url(request),
        )
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "container": container, "quota": dev_container_manager.get_quota_summary(user)}


@router.post("/api/dev-containers/reconcile")
async def reconcile_dev_containers(user: AuthUser = Depends(require_non_viewer)) -> dict:
    summary = await dev_container_manager.reconcile_with_edge_b()
    return {"ok": True, **summary}


@router.get("/api/dev-containers/_auth")
async def nginx_auth_request(
    request: Request,
    container_id: Optional[str] = None,
) -> Response:
    """
    A 端 Nginx `auth_request` 专用零开销鉴权接口（面向 20 GB+ VLA 权重流式直传）：
    - Nginx 透传 `X-Original-URI: /dev-env/<container_id>/...` 与浏览器 Cookie/Authorization
    - 校验通过后返回 200 及响应头：
      - `X-TeleHub-Dev-Upstream`: http://<edge_b_host>:8770
      - `X-TeleHub-Dev-Token`: <container_access_token>
      - `X-TeleHub-Dev-Container`: <container_id>
    """
    orig_uri = request.headers.get("x-original-uri") or ""
    cid = container_id
    if not cid and orig_uri:
        m = _DEV_URI_RE.match(urlsplit(orig_uri).path)
        if m:
            cid = m.group(1)
    if not cid:
        raise HTTPException(status_code=400, detail={"code": "MISSING_CONTAINER_ID", "message": "缺少 container_id"})

    user = _extract_user_for_proxy(request, orig_uri)
    try:
        target = dev_container_manager.resolve_proxy_target(cid, user)
    except ResourceError as exc:
        _raise_err(exc)

    return Response(
        status_code=200,
        headers={
            "X-TeleHub-Dev-Upstream": target.upstream_http_base,
            "X-TeleHub-Dev-Token": target.access_token,
            "X-TeleHub-Dev-Container": target.container_id,
        },
    )


@router.post("/api/dev-containers/{container_id}/start")
async def resume_dev_container(
    container_id: str,
    request: Request,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        container = await dev_container_manager.resume_container(
            container_id,
            user,
            api_public_url=_public_api_url(request),
        )
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "container": container, "quota": dev_container_manager.get_quota_summary(user)}


@router.post("/api/dev-containers/{container_id}/stop")
async def stop_dev_container(
    container_id: str,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        container = await dev_container_manager.stop_container(container_id, user)
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "container": container, "quota": dev_container_manager.get_quota_summary(user)}


@router.delete("/api/dev-containers/{container_id}")
async def destroy_dev_container(
    container_id: str,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        container = await dev_container_manager.destroy_container(container_id, user)
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "container": container, "quota": dev_container_manager.get_quota_summary(user)}


@router.post("/api/dev-containers/{container_id}/freeze")
async def freeze_dev_container(
    container_id: str,
    req: DevFreezeRequest,
    request: Request,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    scheme = "https" if request.url.scheme == "https" else "http"
    host = request.headers.get("host", "127.0.0.1:8000")
    public_base_url = f"{scheme}://{host}"
    try:
        art, job = await dev_container_manager.freeze_and_validate(
            container_id=container_id,
            user=user,
            artifact_name=req.artifact_name,
            version=req.version,
            policy_mode=req.policy_mode,
            entrypoint=req.entrypoint,
            scene_artifact_id=req.scene_artifact_id,
            steps=max(5, min(req.steps, 500)),
            public_base_url=public_base_url,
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


# ==================== MVP dev_live: 容器统一 CLI (check / sim / real) API ====================


@router.get("/api/dev-containers/{container_id}/revisions")
async def list_dev_revisions(container_id: str, request: Request) -> dict:
    user = _resolve_cli_or_user(container_id, request)
    try:
        items = dev_container_manager.list_revisions(container_id, user)
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "items": items}


@router.post("/api/dev-containers/{container_id}/check-report")
async def submit_dev_check_report(
    container_id: str,
    req: DevCheckReportRequest,
    request: Request,
) -> dict:
    user = _resolve_cli_or_user(container_id, request)
    try:
        rev = dev_container_manager.record_check_report(
            container_id=container_id,
            user=user,
            policy_mode=req.policy_mode,
            entrypoint=req.entrypoint,
            code_sha256=req.code_sha256,
            model_version=req.model_version,
            env_hash=req.env_hash,
            scene_version=req.scene_version,
            slots=req.slots,
            service_port=req.service_port,
            check_passed=req.check_passed,
            check_report=req.check_report,
            service_instance_id=req.service_instance_id,
        )
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "revision": rev}


@router.post("/api/dev-containers/{container_id}/launch-sim")
async def launch_dev_sim(
    container_id: str,
    req: DevLaunchSimRequest,
    request: Request,
) -> dict:
    user = _resolve_cli_or_user(container_id, request)
    try:
        result = dev_container_manager.launch_sim_from_dev(
            container_id=container_id,
            user=user,
            service_instance_id=req.service_instance_id,
            code_sha256=req.code_sha256,
            model_version=req.model_version,
            env_hash=req.env_hash,
            policy_mode=req.policy_mode,
            entrypoint=req.entrypoint,
            scene_version=req.scene_version,
            slots=req.slots,
            service_port=req.service_port,
            revision_id=req.revision_id,
            web_base_url=req.web_base_url,
        )
    except ResourceError as exc:
        _raise_err(exc)
    return result


@router.post("/api/dev-containers/{container_id}/launch-real")
async def launch_dev_real(
    container_id: str,
    req: DevLaunchRealRequest,
    request: Request,
) -> dict:
    user = _resolve_cli_or_user(container_id, request)
    try:
        result = dev_container_manager.launch_real_from_dev(
            container_id=container_id,
            user=user,
            service_instance_id=req.service_instance_id,
            code_sha256=req.code_sha256,
            model_version=req.model_version,
            env_hash=req.env_hash,
            policy_mode=req.policy_mode,
            scene_version=req.scene_version,
            revision_id=req.revision_id,
            station_id=req.station_id,
            web_base_url=req.web_base_url,
        )
    except ResourceError as exc:
        _raise_err(exc)
    return result


@router.get("/api/dev-revisions/{revision_id}")
async def get_dev_revision(
    revision_id: str,
    user: AuthUser = Depends(get_current_user),
) -> dict:
    try:
        rev = dev_container_manager.get_revision(revision_id, user)
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "revision": rev}


@router.post("/api/dev-revisions/{revision_id}/sim-verified")
async def mark_dev_revision_sim_verified(
    revision_id: str,
    req: DevRevisionSimVerifyRequest = DevRevisionSimVerifyRequest(),
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        rev = dev_container_manager.mark_revision_sim_verified(
            revision_id=revision_id,
            user=user,
            sim_session_id=req.sim_session_id,
        )
    except ResourceError as exc:
        _raise_err(exc)
    return {"ok": True, "revision": rev}


# ==================== 20 GB+ 分片断点续传直写 /workspace（绕过 code-server WebSocket 内存瓶颈） ====================


def _build_upload_upstream_url(target: DevProxyTarget, endpoint: str, query: str = "", port: int = 6001) -> str:
    clean_ep = endpoint.lstrip("/")
    subpath = f"proxy/{int(port)}/{clean_ep}"
    return _build_upstream_url(target, subpath, query, is_ws=False)


class DevUploadExtractRequest(BaseModel):
    path: str
    dest: str = "."
    remove_after: bool = False


@router.get("/api/dev-containers/{container_id}/upload/health")
async def dev_upload_health(
    container_id: str,
    user: AuthUser = Depends(get_current_user),
) -> dict:
    try:
        target = dev_container_manager.resolve_proxy_target(container_id, user)
    except ResourceError as exc:
        _raise_err(exc)

    url = _build_upload_upstream_url(target, "health")
    headers = {"X-TeleHub-Dev-Token": target.access_token} if target.access_token else {}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=5.0, read=5.0, write=5.0, pool=5.0), trust_env=False) as client:
            resp = await client.get(url, headers=headers)
            if resp.status_code == 200:
                data = resp.json()
                if isinstance(data, dict) and data.get("ok"):
                    return {"ok": True, "ready": True, **data}
            return {
                "ok": True,
                "ready": False,
                "status_code": resp.status_code,
                "detail": "容器内尚未启动分片上传服务（请在 IDE 终端执行 `telehub upload-server --daemon`）",
            }
    except Exception as exc:
        return {
            "ok": True,
            "ready": False,
            "detail": f"无法探测容器分片上传服务：{exc}",
        }


@router.get("/api/dev-containers/{container_id}/upload/stat")
async def dev_upload_stat(
    container_id: str,
    request: Request,
    user: AuthUser = Depends(get_current_user),
) -> dict:
    try:
        target = dev_container_manager.resolve_proxy_target(container_id, user)
    except ResourceError as exc:
        _raise_err(exc)

    url = _build_upload_upstream_url(target, "stat", request.url.query)
    headers = {"X-TeleHub-Dev-Token": target.access_token} if target.access_token else {}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=10.0, read=15.0, write=10.0, pool=10.0), trust_env=False) as client:
            resp = await client.get(url, headers=headers)
    except Exception as exc:
        raise HTTPException(status_code=502, detail={"code": "UPLOAD_UNREACHABLE", "message": f"连接容器上传服务失败：{exc}"})
    if resp.status_code >= 400:
        raise HTTPException(status_code=resp.status_code, detail={"code": "UPLOAD_STAT_FAILED", "message": resp.text[:300]})
    return resp.json()


@router.put("/api/dev-containers/{container_id}/upload/chunk")
async def dev_upload_chunk(
    container_id: str,
    request: Request,
    user: AuthUser = Depends(require_non_viewer),
) -> Response:
    try:
        target = dev_container_manager.resolve_proxy_target(container_id, user)
    except ResourceError as exc:
        _raise_err(exc)

    # 每片由浏览器固定切为 <= 16 MiB；读成定长 bytes + 显式 Content-Length，避免触发 B 端 dev_gateway 拒绝 Transfer-Encoding: chunked (501)
    raw_chunk = await request.body()
    url = _build_upload_upstream_url(target, "upload-chunk", request.url.query)
    fwd_headers: dict[str, str] = {
        "Content-Length": str(len(raw_chunk)),
        "Content-Type": request.headers.get("content-type") or "application/octet-stream",
    }
    if target.access_token:
        fwd_headers["X-TeleHub-Dev-Token"] = target.access_token

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=180.0, write=180.0, pool=10.0),
            trust_env=False,
        ) as client:
            resp = await client.put(url, headers=fwd_headers, content=raw_chunk)
    except Exception as exc:
        raise HTTPException(status_code=502, detail={"code": "UPLOAD_CHUNK_FAILED", "message": f"分片转发失败：{exc}"})

    return Response(
        content=resp.content,
        status_code=resp.status_code,
        media_type=resp.headers.get("content-type", "application/json"),
    )


@router.post("/api/dev-containers/{container_id}/upload/extract")
async def dev_upload_extract(
    container_id: str,
    req: DevUploadExtractRequest,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    try:
        target = dev_container_manager.resolve_proxy_target(container_id, user)
    except ResourceError as exc:
        _raise_err(exc)

    url = _build_upload_upstream_url(target, "extract")
    headers = {"Content-Type": "application/json"}
    if target.access_token:
        headers["X-TeleHub-Dev-Token"] = target.access_token
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=1800.0, write=30.0, pool=10.0),
            trust_env=False,
        ) as client:
            resp = await client.post(url, headers=headers, json=req.model_dump())
    except Exception as exc:
        raise HTTPException(status_code=502, detail={"code": "EXTRACT_FAILED", "message": f"调用容器解压失败：{exc}"})
    if resp.status_code >= 400:
        raise HTTPException(status_code=resp.status_code, detail={"code": "EXTRACT_FAILED", "message": resp.text[:400]})
    return resp.json()


# ==================== 全流式鉴权反代：/dev-env/{container_id}/* ====================


def _build_upstream_url(target: DevProxyTarget, subpath: str, query: str, is_ws: bool = False) -> str:
    base = target.upstream_ws_base if is_ws else target.upstream_http_base
    clean_sub = subpath.lstrip("/")
    if target.route_path:
        prefix = target.route_path.rstrip("/")
        path = f"{prefix}/{clean_sub}" if clean_sub else f"{prefix}/"
    else:
        path = f"/{clean_sub}" if clean_sub else "/"
    return f"{base}{path}" + (f"?{query}" if query else "")


async def _request_body_stream(request: Request) -> AsyncIterator[bytes]:
    async for chunk in request.stream():
        if chunk:
            yield chunk


async def _proxy_http_streaming(
    container_id: str,
    subpath: str,
    request: Request,
    mount_prefix: str = "/dev-env",
) -> Response:
    user = _extract_user_for_proxy(request)
    try:
        target = dev_container_manager.resolve_proxy_target(container_id, user)
    except ResourceError as exc:
        _raise_err(exc)

    upstream_url = _build_upstream_url(target, subpath, request.url.query, is_ws=False)

    fwd_headers = {
        k: v
        for k, v in request.headers.items()
        if k.lower() not in _HOP_BY_HOP_HEADERS and k.lower() != "cookie"
    }
    fwd_headers["X-Forwarded-Prefix"] = f"{mount_prefix}/{container_id}"
    if target.access_token:
        fwd_headers["X-TeleHub-Dev-Token"] = target.access_token

    has_body = request.method.upper() not in ("GET", "HEAD", "OPTIONS")
    client = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=10.0, read=None, write=None, pool=10.0),
        follow_redirects=False,
        trust_env=False,
    )
    try:
        upstream_req = client.build_request(
            method=request.method,
            url=upstream_url,
            headers=fwd_headers,
            content=_request_body_stream(request) if has_body else None,
        )
        upstream_resp = await client.send(upstream_req, stream=True)
    except Exception as exc:
        await client.aclose()
        raise HTTPException(
            status_code=502,
            detail={
                "code": "IDE_UNREACHABLE",
                "message": f"无法连接 B 端开发容器网关 ({target.upstream_http_base})：{exc}",
            },
        )

    resp_headers: dict[str, str] = {}
    for k, v in upstream_resp.headers.items():
        kl = k.lower()
        if kl in _HOP_BY_HOP_HEADERS or kl in ("x-frame-options", "content-encoding"):
            continue
        if kl == "location" and v.startswith("/") and not v.startswith(f"{mount_prefix}/{container_id}"):
            resp_headers[k] = f"{mount_prefix}/{container_id}{v}"
        else:
            resp_headers[k] = v

    async def _cleanup() -> None:
        await upstream_resp.aclose()
        await client.aclose()

    return StreamingResponse(
        content=upstream_resp.aiter_bytes(chunk_size=256 * 1024),
        status_code=upstream_resp.status_code,
        headers=resp_headers,
        background=BackgroundTask(_cleanup),
    )


async def _proxy_ws_impl(websocket: WebSocket, container_id: str, subpath: str) -> None:
    raw_token = websocket.query_params.get("token") or websocket.cookies.get("telehub_token")
    user = resolve_user_from_token(raw_token)
    if user is None:
        await websocket.close(code=4001, reason="Unauthorized")
        return
    try:
        target = dev_container_manager.resolve_proxy_target(container_id, user)
    except ResourceError:
        await websocket.close(code=4003, reason="Forbidden or container not running")
        return

    await websocket.accept()
    upstream_url = _build_upstream_url(target, subpath, websocket.url.query, is_ws=True)
    extra_headers = {"X-TeleHub-Dev-Token": target.access_token} if target.access_token else None

    try:
        async with websockets.connect(
            upstream_url,
            max_size=None,
            ping_interval=30,
            ping_timeout=120,
            proxy=None,
            additional_headers=extra_headers,
        ) as up_ws:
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


# ---- Primary Scheme B routes: /dev-env/{container_id}/* ----

@router.api_route(
    "/dev-env/{container_id}",
    methods=["GET", "HEAD"],
)
async def dev_env_root_redirect(container_id: str, request: Request) -> Response:
    qs = f"?{request.url.query}" if request.url.query else "?folder=/workspace"
    return RedirectResponse(url=f"/dev-env/{container_id}/{qs}", status_code=307)


@router.api_route(
    "/dev-env/{container_id}/{subpath:path}",
    methods=["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"],
)
async def dev_env_path(container_id: str, subpath: str, request: Request) -> Response:
    return await _proxy_http_streaming(container_id, subpath, request, mount_prefix="/dev-env")


@router.websocket("/dev-env/{container_id}/{subpath:path}")
async def dev_env_ws(websocket: WebSocket, container_id: str, subpath: str) -> None:
    await _proxy_ws_impl(websocket, container_id, subpath)


# ---- Backward-compatible alias: /dev-proxy/{container_id}/* ----

@router.api_route(
    "/dev-proxy/{container_id}",
    methods=["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"],
)
async def dev_proxy_root(container_id: str, request: Request) -> Response:
    return await _proxy_http_streaming(container_id, "", request, mount_prefix="/dev-proxy")


@router.api_route(
    "/dev-proxy/{container_id}/{subpath:path}",
    methods=["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"],
)
async def dev_proxy_path(container_id: str, subpath: str, request: Request) -> Response:
    return await _proxy_http_streaming(container_id, subpath, request, mount_prefix="/dev-proxy")


@router.websocket("/dev-proxy/{container_id}/{subpath:path}")
async def dev_proxy_ws(websocket: WebSocket, container_id: str, subpath: str) -> None:
    await _proxy_ws_impl(websocket, container_id, subpath)
