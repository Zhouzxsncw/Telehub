"""
TeleHub v2.0 资产与策略库路由（BYOC / BYOS）：
- GET  /api/catalog                   平台锁定机器人型号 + 预置基础镜像列表
- GET  /api/sdk/vla-template          下载/查看 tongrobot_vla_sdk.py 模板
- GET  /files/{kind}/{filename}       供 B 端拉取的 SHA256 资产文件静态分发
- GET/POST/DELETE /api/policies       用户策略包上传（SHA256 落盘 + 永久通行证自动继承）
- GET/POST/DELETE /api/scenes         自定义仿真场景包上传
- POST /api/policies/{id}/validate    触发 B 端无外网沙盒冒烟验签
- GET  /api/validations/{job_id}      查询验签进度与历史日志
"""

from __future__ import annotations

import hashlib
from pathlib import Path
import re
import tarfile
from typing import Optional
import zipfile

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel
from sqlalchemy import select, update

from ..auth import AuthUser, get_current_user, get_optional_user, require_non_viewer
from ..catalog import (
    BASE_IMAGES,
    DEFAULT_BASE_IMAGE_ID,
    ROBOT_MODEL_IDS,
    ROBOT_MODELS,
    SELECTABLE_BASE_IMAGE_IDS,
)
from ..config import settings
from ..db import SessionLocal
from ..models import PolicyArtifact, PolicyMode, SceneArtifact, User, UserRole, utcnow
from ..resource_manager import _ts
from ..validation_manager import validation_manager

router = APIRouter()

MAX_UPLOAD_BYTES = 512 * 1024 * 1024  # 512 MiB
_SAFE_FILENAME_RE = re.compile(r"^[a-f0-9]{64}\.(?:zip|tar\.gz)$")


class ValidatePolicyRequest(BaseModel):
    scene_artifact_id: Optional[int] = None
    steps: int = 50


def _public_base_url(request: Request) -> str:
    scheme = request.url.scheme or "http"
    host = request.headers.get("host", "localhost:8000")
    return f"{scheme}://{host}"


async def _save_and_verify_archive(upload: UploadFile, kind: str) -> tuple[str, int, str]:
    filename = (upload.filename or "").lower()
    is_zip = filename.endswith(".zip")
    is_targz = filename.endswith(".tar.gz") or filename.endswith(".tgz")
    if not (is_zip or is_targz):
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_FILE", "message": "仅支持上传 .zip、.tar.gz 或 .tgz 压缩包"},
        )

    ext = "zip" if is_zip else "tar.gz"
    dest_dir = settings.resolve_upload_dir() / kind
    dest_dir.mkdir(parents=True, exist_ok=True)
    tmp_path = dest_dir / f".tmp_{id(upload)}_{hashlib.sha1(filename.encode()).hexdigest()[:8]}.{ext}"

    hasher = hashlib.sha256()
    total = 0
    try:
        with tmp_path.open("wb") as out:
            while True:
                chunk = await upload.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail={"code": "FILE_TOO_LARGE", "message": "上传文件超过 512 MiB 上限"},
                    )
                hasher.update(chunk)
                out.write(chunk)

        if total == 0:
            raise HTTPException(status_code=400, detail={"code": "EMPTY_FILE", "message": "上传文件为空"})

        if is_zip:
            try:
                with zipfile.ZipFile(tmp_path, "r") as zf:
                    names = zf.namelist()
                    if not names:
                        raise ValueError("压缩包内无任何文件")
                    for member in names:
                        if member.startswith("/") or ".." in Path(member).parts:
                            raise ValueError(f"压缩包包含非法路径：{member}")
            except zipfile.BadZipFile:
                raise HTTPException(
                    status_code=400,
                    detail={"code": "BAD_ARCHIVE", "message": "无效的 ZIP 文件，请重新打包后上传"},
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail={"code": "BAD_ARCHIVE", "message": str(exc)})
        else:
            try:
                with tarfile.open(tmp_path, "r:gz") as tf:
                    members = tf.getmembers()
                    if not members:
                        raise ValueError("压缩包内无任何文件")
                    for member in members:
                        if member.name.startswith("/") or ".." in Path(member.name).parts:
                            raise ValueError(f"压缩包包含非法路径：{member.name}")
                        if member.issym() or member.islnk():
                            raise ValueError(f"出于安全考虑，禁止包含软/硬链接：{member.name}")
            except tarfile.TarError:
                raise HTTPException(
                    status_code=400,
                    detail={"code": "BAD_ARCHIVE", "message": "无效的 .tar.gz 文件，请重新打包后上传"},
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail={"code": "BAD_ARCHIVE", "message": str(exc)})

        digest = hasher.hexdigest()
        final_name = f"{digest}.{ext}"
        final_path = dest_dir / final_name
        tmp_path.replace(final_path)
        return digest, total, f"/files/{kind}/{final_name}"
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def _policy_to_dict(art: PolicyArtifact, owner_name: str) -> dict:
    return {
        "id": art.id,
        "user_id": art.user_id,
        "owner": owner_name,
        "name": art.name,
        "version": art.version,
        "robot_model": art.robot_model,
        "image_id": art.image_id,
        "frozen_image_id": art.frozen_image_id,
        "policy_mode": art.policy_mode.value,
        "source_type": art.source_type,
        "dev_container_id": art.dev_container_id,
        "file_url": art.file_url,
        "sha256": art.sha256,
        "entrypoint": art.entrypoint,
        "verified": art.verified,
        "sim_verified": art.sim_verified,
        "sim_verified_at": _ts(art.sim_verified_at),
        "validation_report": art.validation_report,
        "created_at": _ts(art.created_at) or 0.0,
    }


def _scene_to_dict(art: SceneArtifact, owner_name: str) -> dict:
    return {
        "id": art.id,
        "user_id": art.user_id,
        "owner": owner_name,
        "name": art.name,
        "robot_model": art.robot_model,
        "file_url": art.file_url,
        "sha256": art.sha256,
        "verified": art.verified,
        "created_at": _ts(art.created_at) or 0.0,
    }


@router.get("/api/catalog")
async def get_catalog() -> dict:
    return {
        "robots": ROBOT_MODELS,
        "images": BASE_IMAGES,
        "sdk_url": "/api/sdk/vla-template",
    }


@router.get("/api/sdk/vla-template")
async def get_vla_sdk_template() -> PlainTextResponse:
    sdk_path = Path(__file__).resolve().parents[3] / "sdk" / "tongrobot_vla_sdk.py"
    if not sdk_path.is_file():
        raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "SDK 模板文件未找到"})
    return PlainTextResponse(
        content=sdk_path.read_text(encoding="utf-8"),
        headers={"Content-Disposition": 'attachment; filename="tongrobot_vla_sdk.py"'},
    )


@router.get("/api/sdk/telehub-cli")
async def get_telehub_cli_script() -> PlainTextResponse:
    cli_path = Path(__file__).resolve().parents[3] / "sdk" / "telehub_cli.py"
    if not cli_path.is_file():
        raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "telehub_cli.py 未找到"})
    return PlainTextResponse(
        content=cli_path.read_text(encoding="utf-8"),
        headers={"Content-Disposition": 'attachment; filename="telehub_cli.py"'},
    )


@router.get("/api/sdk/start-here")
async def get_start_here_guide() -> PlainTextResponse:
    doc_path = Path(__file__).resolve().parents[3] / "sdk" / "START_HERE.md"
    if not doc_path.is_file():
        raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "START_HERE.md 未找到"})
    return PlainTextResponse(
        content=doc_path.read_text(encoding="utf-8"),
        headers={"Content-Disposition": 'attachment; filename="START_HERE.md"'},
    )


@router.get("/api/sdk/ai-adapter-prompt")
async def get_ai_adapter_prompt() -> PlainTextResponse:
    from urllib.parse import quote

    doc_path = Path(__file__).resolve().parents[3] / "docs" / "云端开发容器_AI代码适配提示词.md"
    if not doc_path.is_file():
        raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "AI 代码适配提示词未找到"})
    utf8_name = quote("云端开发容器_AI代码适配提示词.md")
    return PlainTextResponse(
        content=doc_path.read_text(encoding="utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="telehub_dev_live_ai_adapter_prompt.md"; filename*=UTF-8\'\'{utf8_name}'
        },
    )


@router.get("/files/{kind}/{filename}")
async def download_artifact_file(kind: str, filename: str) -> FileResponse:
    if kind not in ("policies", "scenes") or not _SAFE_FILENAME_RE.match(filename):
        raise HTTPException(status_code=400, detail={"code": "INVALID_PATH", "message": "非法文件路径"})
    path = settings.resolve_upload_dir() / kind / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "资产文件不存在"})
    media = "application/gzip" if filename.endswith(".tar.gz") else "application/zip"
    return FileResponse(path=str(path), media_type=media, filename=filename)


@router.get("/api/policies")
async def list_policies(
    robot_model: Optional[str] = None,
    user: Optional[AuthUser] = Depends(get_optional_user),
) -> dict:
    with SessionLocal() as db:
        stmt = (
            select(PolicyArtifact, User.username)
            .join(User, PolicyArtifact.user_id == User.id)
            .order_by(PolicyArtifact.created_at.desc())
        )
        if robot_model:
            stmt = stmt.where(PolicyArtifact.robot_model == robot_model)
        if user is not None and user.role != UserRole.ADMIN:
            stmt = stmt.where(PolicyArtifact.user_id == user.id)
        rows = db.execute(stmt).all()
        return {"items": [_policy_to_dict(art, uname) for art, uname in rows]}


@router.post("/api/policies")
async def upload_policy(
    file: UploadFile = File(...),
    name: str = Form(...),
    version: str = Form("v1"),
    robot_model: str = Form("g1_dex3"),
    image_id: str = Form(DEFAULT_BASE_IMAGE_ID),
    policy_mode: str = Form("vla_with_sonic"),
    entrypoint: str = Form("main:ExampleMyVLAPolicy"),
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    clean_name = name.strip()
    clean_ep = entrypoint.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail={"code": "INVALID_NAME", "message": "策略名称不能为空"})
    if ":" not in clean_ep:
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_ENTRYPOINT", "message": "entrypoint 必须为 module:ClassName 格式（如 main:MyVLA）"},
        )
    if robot_model not in ROBOT_MODEL_IDS:
        raise HTTPException(status_code=400, detail={"code": "INVALID_ROBOT", "message": f"不支持的机型：{robot_model}"})
    if image_id not in SELECTABLE_BASE_IMAGE_IDS:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "INVALID_IMAGE",
                "message": f"不支持的自定义策略基础镜像：{image_id}（请基于 {DEFAULT_BASE_IMAGE_ID} 构建；mvp/b-edge:sonic-v1.2-slim-bundle-20261211 为路线 1 常驻容器 b-edge-real 专用）",
            },
        )
    try:
        mode_enum = PolicyMode(policy_mode)
    except ValueError:
        raise HTTPException(status_code=400, detail={"code": "INVALID_MODE", "message": f"不支持的策略模式：{policy_mode}"})

    sha256, size_bytes, rel_url = await _save_and_verify_archive(file, "policies")

    with SessionLocal() as db:
        # 完整 5 项指纹通行证校验：代码/权重(sha256)、机型、基础镜像、模式、入口类全部一致才免重验
        prev_verified = db.execute(
            select(PolicyArtifact).where(
                PolicyArtifact.user_id == user.id,
                PolicyArtifact.robot_model == robot_model,
                PolicyArtifact.sha256 == sha256,
                PolicyArtifact.image_id == image_id,
                PolicyArtifact.policy_mode == mode_enum,
                PolicyArtifact.entrypoint == clean_ep,
                PolicyArtifact.verified.is_(True),
            ).limit(1)
        ).scalar_one_or_none()

        prev_sim_verified = db.execute(
            select(PolicyArtifact).where(
                PolicyArtifact.user_id == user.id,
                PolicyArtifact.robot_model == robot_model,
                PolicyArtifact.sha256 == sha256,
                PolicyArtifact.image_id == image_id,
                PolicyArtifact.policy_mode == mode_enum,
                PolicyArtifact.entrypoint == clean_ep,
                PolicyArtifact.sim_verified.is_(True),
            ).limit(1)
        ).scalar_one_or_none()

        art = PolicyArtifact(
            user_id=user.id,
            name=clean_name,
            version=version.strip() or "v1",
            robot_model=robot_model,
            image_id=image_id,
            policy_mode=mode_enum,
            source_type="upload",
            file_url=rel_url,
            sha256=sha256,
            entrypoint=clean_ep,
            verified=prev_verified is not None,
            sim_verified=prev_sim_verified is not None,
            sim_verified_at=prev_sim_verified.sim_verified_at if prev_sim_verified else None,
            validation_report=prev_verified.validation_report if prev_verified else None,
        )
        db.add(art)
        db.commit()
        db.refresh(art)
        return {
            "ok": True,
            "size_bytes": size_bytes,
            "policy": _policy_to_dict(art, user.username),
        }


@router.delete("/api/policies/{policy_id}")
async def delete_policy(
    policy_id: int,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    with SessionLocal() as db:
        art = db.get(PolicyArtifact, policy_id)
        if art is None:
            raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "策略包不存在"})
        if art.user_id != user.id and user.role != UserRole.ADMIN:
            raise HTTPException(status_code=403, detail={"code": "FORBIDDEN", "message": "无权删除他人的策略包"})
        db.delete(art)
        db.commit()
        return {"ok": True}


@router.get("/api/scenes")
async def list_scenes(
    robot_model: Optional[str] = None,
    user: Optional[AuthUser] = Depends(get_optional_user),
) -> dict:
    with SessionLocal() as db:
        stmt = (
            select(SceneArtifact, User.username)
            .join(User, SceneArtifact.user_id == User.id)
            .order_by(SceneArtifact.created_at.desc())
        )
        if robot_model:
            stmt = stmt.where(SceneArtifact.robot_model == robot_model)
        if user is not None and user.role != UserRole.ADMIN:
            stmt = stmt.where(SceneArtifact.user_id == user.id)
        rows = db.execute(stmt).all()
        return {"items": [_scene_to_dict(art, uname) for art, uname in rows]}


@router.post("/api/scenes")
async def upload_scene(
    file: UploadFile = File(...),
    name: str = Form(...),
    robot_model: str = Form("g1_dex3"),
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    clean_name = name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail={"code": "INVALID_NAME", "message": "场景名称不能为空"})
    if robot_model not in ROBOT_MODEL_IDS:
        raise HTTPException(status_code=400, detail={"code": "INVALID_ROBOT", "message": f"不支持的机型：{robot_model}"})

    sha256, size_bytes, rel_url = await _save_and_verify_archive(file, "scenes")
    with SessionLocal() as db:
        art = SceneArtifact(
            user_id=user.id,
            name=clean_name,
            robot_model=robot_model,
            file_url=rel_url,
            sha256=sha256,
            verified=False,
        )
        db.add(art)
        db.commit()
        db.refresh(art)
        return {
            "ok": True,
            "size_bytes": size_bytes,
            "scene": _scene_to_dict(art, user.username),
        }


@router.delete("/api/scenes/{scene_id}")
async def delete_scene(
    scene_id: int,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    with SessionLocal() as db:
        art = db.get(SceneArtifact, scene_id)
        if art is None:
            raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "场景包不存在"})
        if art.user_id != user.id and user.role != UserRole.ADMIN:
            raise HTTPException(status_code=403, detail={"code": "FORBIDDEN", "message": "无权删除他人的场景包"})
        db.delete(art)
        db.commit()
        return {"ok": True}


@router.post("/api/policies/{policy_id}/validate")
async def start_policy_validation(
    policy_id: int,
    req: ValidatePolicyRequest,
    request: Request,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    with SessionLocal() as db:
        policy = db.get(PolicyArtifact, policy_id)
        if policy is None:
            raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "策略包不存在"})
        if policy.user_id != user.id and user.role != UserRole.ADMIN:
            raise HTTPException(status_code=403, detail={"code": "FORBIDDEN", "message": "无权验签他人的策略包"})

        scene: Optional[SceneArtifact] = None
        if req.scene_artifact_id is not None:
            scene = db.get(SceneArtifact, req.scene_artifact_id)
            if scene is None:
                raise HTTPException(status_code=404, detail={"code": "SCENE_NOT_FOUND", "message": "指定的场景包不存在"})

    base_http = _public_base_url(request)
    code_url = policy.file_url if policy.file_url.startswith("http") else f"{base_http}{policy.file_url}"
    scene_url = (
        (scene.file_url if scene.file_url.startswith("http") else f"{base_http}{scene.file_url}")
        if scene is not None
        else None
    )

    job = validation_manager.start_job(
        policy=policy,
        scene=scene,
        username=user.username,
        code_url=code_url,
        scene_url=scene_url,
        steps=req.steps,
    )
    ws_scheme = "wss" if request.url.scheme == "https" else "ws"
    host = request.headers.get("host", "localhost:8000")
    return {
        "ok": True,
        "job_id": job.job_id,
        "status": job.status,
        "ws_log_url": f"{ws_scheme}://{host}/ws/validations/{job.job_id}",
    }


@router.post("/api/policies/{policy_id}/sim-verified")
async def mark_policy_sim_verified(
    policy_id: int,
    user: AuthUser = Depends(require_non_viewer),
) -> dict:
    """第二道门禁：在云仿真中完成交互测试（SONIC→VLA 抓取）后，点亮 sim_verified 解锁真机。"""
    with SessionLocal() as db:
        art = db.get(PolicyArtifact, policy_id)
        if art is None:
            raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "策略包不存在"})
        if art.user_id != user.id and user.role != UserRole.ADMIN:
            raise HTTPException(status_code=403, detail={"code": "FORBIDDEN", "message": "无权确认他人的策略包"})
        if not art.verified:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "SMOKE_VERIFY_REQUIRED",
                    "message": "请先通过第 1 道「无头冒烟验签 (verified)」，再进行云仿真交互验签",
                },
            )
        now = utcnow()
        db.execute(
            update(PolicyArtifact)
            .where(
                PolicyArtifact.user_id == art.user_id,
                PolicyArtifact.robot_model == art.robot_model,
                PolicyArtifact.sha256 == art.sha256,
                PolicyArtifact.image_id == art.image_id,
                PolicyArtifact.policy_mode == art.policy_mode,
                PolicyArtifact.entrypoint == art.entrypoint,
            )
            .values(sim_verified=True, sim_verified_at=now)
        )
        db.commit()
        db.refresh(art)
        owner = db.get(User, art.user_id)
        return {"ok": True, "policy": _policy_to_dict(art, owner.username if owner else user.username)}


@router.get("/api/validations/{job_id}")
async def get_validation_status(
    job_id: str,
    _user: AuthUser = Depends(get_current_user),
) -> dict:
    job = validation_manager.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail={"code": "JOB_NOT_FOUND", "message": "验签任务不存在或已过期"})
    return job.to_dict()
