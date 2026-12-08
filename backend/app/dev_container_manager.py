"""
TeleHub v2.1 云端开发容器（Dev Container）调度与不可变冻结发布管理器：
- 管理 dev_containers 表生命周期（STARTING / RUNNING / STOPPED / DESTROYED）
- 30 分钟无活动自动休眠（保留 /workspace 持久卷）
- `dev_freeze`：调用 B 端冻结只读快照 → 入库不可变 PolicyArtifact (source_type="dev_freeze") → 立即触发 validate 冒烟验签
"""

from __future__ import annotations

import asyncio
from datetime import timedelta
import json
from typing import Any, Optional
from uuid import uuid4

from sqlalchemy import select
import websockets

from .auth import AuthUser
from .catalog import BASE_IMAGE_IDS, ROBOT_MODEL_IDS
from .config import settings
from .db import SessionLocal
from .models import (
    DevContainer,
    DevContainerStatus,
    PolicyArtifact,
    PolicyMode,
    SceneArtifact,
    User,
    UserRole,
    utcnow,
)
from .resource_manager import ResourceError, _as_utc, _ts
from .station_logger import station_logger
from .validation_manager import ValidationJob, validation_manager


async def _send_b_dev_rpc(
    edge_b_host: str,
    edge_b_port: int,
    payload: dict[str, Any],
    expect_event: str,
    timeout_s: float = 30.0,
) -> dict[str, Any]:
    url = f"ws://{edge_b_host}:{edge_b_port}/control"
    try:
        async with websockets.connect(url, open_timeout=6.0, max_size=512 * 1024, proxy=None) as ws:
            await ws.send(json.dumps(payload))
            loop = asyncio.get_running_loop()
            deadline = loop.time() + timeout_s
            while True:
                rem = deadline - loop.time()
                if rem <= 0:
                    raise ResourceError(504, "EDGE_TIMEOUT", f"等待 B 端返回 {expect_event} 超时")
                raw = await asyncio.wait_for(ws.recv(), timeout=rem)
                if isinstance(raw, bytes):
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if msg.get("type") == "event" and msg.get("event") == expect_event:
                    return msg.get("data") if isinstance(msg.get("data"), dict) else {}
                if msg.get("type") == "event" and msg.get("event") in ("dev_error", "bad_message"):
                    detail = str((msg.get("data") or {}).get("detail") or msg.get("event"))
                    raise ResourceError(502, "EDGE_DEV_ERROR", f"B 端开发容器操作失败：{detail}")
                if msg.get("type") == "error":
                    detail = str(msg.get("message") or msg.get("detail") or "B 端返回错误")
                    raise ResourceError(502, "EDGE_DEV_ERROR", detail)
    except ResourceError:
        raise
    except Exception as exc:
        raise ResourceError(502, "EDGE_UNREACHABLE", f"无法连接 B 端 ({url}) 执行开发容器操作：{exc}")


def container_to_dict(row: DevContainer, owner_name: str) -> dict[str, Any]:
    return {
        "id": row.id,
        "user_id": row.user_id,
        "owner": owner_name,
        "name": row.name,
        "robot_model": row.robot_model,
        "base_image_id": row.base_image_id,
        "edge_b_host": row.edge_b_host,
        "ide_port": row.ide_port,
        "volume_path": row.volume_path,
        "gpu_enabled": row.gpu_enabled,
        "status": row.status.value,
        "ide_proxy_url": f"/dev-proxy/{row.id}/" if row.status == DevContainerStatus.RUNNING and row.ide_port else None,
        "last_active_at": _ts(row.last_active_at),
        "created_at": _ts(row.created_at),
    }


class DevContainerManager:
    async def sweep_idle_containers(self) -> None:
        cutoff = utcnow() - timedelta(seconds=settings.dev_idle_timeout_sec)
        to_stop: list[tuple[str, str]] = []
        with SessionLocal() as db:
            running = db.execute(
                select(DevContainer).where(DevContainer.status == DevContainerStatus.RUNNING)
            ).scalars().all()
            for c in running:
                last_act = _as_utc(c.last_active_at) or _as_utc(c.created_at)
                if last_act is not None and last_act < cutoff:
                    c.status = DevContainerStatus.STOPPED
                    to_stop.append((c.id, c.edge_b_host))
            if to_stop:
                db.commit()

        for cid, host in to_stop:
            station_logger.info("dev_container=%s event=idle_auto_stop host=%s", cid, host)
            try:
                await _send_b_dev_rpc(
                    host,
                    settings.edge_b_port,
                    {"type": "dev_stop", "container_id": cid, "destroy_volume": False},
                    expect_event="dev_stopped",
                    timeout_s=10.0,
                )
            except Exception:
                pass

    async def list_containers(self, user: AuthUser) -> list[dict[str, Any]]:
        await self.sweep_idle_containers()
        with SessionLocal() as db:
            stmt = (
                select(DevContainer, User.username)
                .join(User, DevContainer.user_id == User.id)
                .where(DevContainer.status != DevContainerStatus.DESTROYED)
                .order_by(DevContainer.created_at.desc())
            )
            if user.role != UserRole.ADMIN:
                stmt = stmt.where(DevContainer.user_id == user.id)
            rows = db.execute(stmt).all()
            return [container_to_dict(c, uname) for c, uname in rows]

    async def create_and_start(
        self,
        *,
        user: AuthUser,
        name: str,
        robot_model: str,
        base_image_id: str,
        gpu_enabled: bool = False,
    ) -> dict[str, Any]:
        if robot_model not in ROBOT_MODEL_IDS:
            raise ResourceError(400, "INVALID_ROBOT", f"不支持的机型：{robot_model}")
        if base_image_id not in BASE_IMAGE_IDS:
            raise ResourceError(400, "INVALID_IMAGE", f"不支持的基础镜像：{base_image_id}")

        cid = f"dev_u{user.id}_{uuid4().hex[:6]}"
        edge_b_host = settings.edge_b_host
        clean_name = name.strip() or f"{robot_model} 开发容器"

        with SessionLocal() as db:
            row = DevContainer(
                id=cid,
                user_id=user.id,
                name=clean_name,
                robot_model=robot_model,
                base_image_id=base_image_id,
                edge_b_host=edge_b_host,
                gpu_enabled=gpu_enabled,
                status=DevContainerStatus.STARTING,
                last_active_at=utcnow(),
            )
            db.add(row)
            db.commit()

        try:
            data = await _send_b_dev_rpc(
                edge_b_host,
                settings.edge_b_port,
                {
                    "type": "dev_start",
                    "container_id": cid,
                    "user_id": user.id,
                    "username": user.username,
                    "image_id": base_image_id,
                    "robot_model": robot_model,
                    "gpu_enabled": gpu_enabled,
                },
                expect_event="dev_ready",
                timeout_s=45.0,
            )
        except Exception:
            with SessionLocal() as db:
                row = db.get(DevContainer, cid)
                if row is not None:
                    row.status = DevContainerStatus.STOPPED
                    db.commit()
            raise

        with SessionLocal() as db:
            row = db.get(DevContainer, cid)
            assert row is not None
            row.ide_port = int(data["ide_port"]) if data.get("ide_port") else None
            row.volume_path = str(data.get("volume_path") or f"/data/dev_volumes/{cid}")
            row.status = DevContainerStatus.RUNNING
            row.last_active_at = utcnow()
            db.commit()
            db.refresh(row)
            station_logger.info(
                "dev_container=%s event=started user=%s ide_port=%s gpu=%s",
                cid,
                user.username,
                row.ide_port,
                gpu_enabled,
            )
            return container_to_dict(row, user.username)

    async def resume_container(self, container_id: str, user: AuthUser) -> dict[str, Any]:
        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            if row is None or row.status == DevContainerStatus.DESTROYED:
                raise ResourceError(404, "DEV_NOT_FOUND", "开发容器不存在或已销毁")
            if row.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权操作他人的开发容器")
            row.status = DevContainerStatus.STARTING
            db.commit()
            edge_b_host = row.edge_b_host
            image_id = row.base_image_id
            robot_model = row.robot_model
            gpu_enabled = row.gpu_enabled
            owner_id = row.user_id

        data = await _send_b_dev_rpc(
            edge_b_host,
            settings.edge_b_port,
            {
                "type": "dev_start",
                "container_id": container_id,
                "user_id": owner_id,
                "username": user.username,
                "image_id": image_id,
                "robot_model": robot_model,
                "gpu_enabled": gpu_enabled,
            },
            expect_event="dev_ready",
            timeout_s=45.0,
        )

        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            assert row is not None
            row.ide_port = int(data["ide_port"]) if data.get("ide_port") else row.ide_port
            row.volume_path = str(data.get("volume_path") or row.volume_path or "")
            row.status = DevContainerStatus.RUNNING
            row.last_active_at = utcnow()
            db.commit()
            db.refresh(row)
            owner = db.get(User, row.user_id)
            return container_to_dict(row, owner.username if owner else user.username)

    async def stop_container(
        self,
        container_id: str,
        user: AuthUser,
        destroy_volume: bool = False,
    ) -> dict[str, Any]:
        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            if row is None:
                raise ResourceError(404, "DEV_NOT_FOUND", "开发容器不存在")
            if row.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权操作他人的开发容器")
            edge_b_host = row.edge_b_host

        try:
            await _send_b_dev_rpc(
                edge_b_host,
                settings.edge_b_port,
                {"type": "dev_stop", "container_id": container_id, "destroy_volume": destroy_volume},
                expect_event="dev_stopped",
                timeout_s=15.0,
            )
        except ResourceError:
            # Allow stopping/cleaning DB record even if B container already exited
            pass

        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            assert row is not None
            row.status = DevContainerStatus.DESTROYED if destroy_volume else DevContainerStatus.STOPPED
            row.ide_port = None if destroy_volume else row.ide_port
            db.commit()
            db.refresh(row)
            owner = db.get(User, row.user_id)
            return container_to_dict(row, owner.username if owner else user.username)

    async def freeze_and_validate(
        self,
        *,
        container_id: str,
        user: AuthUser,
        artifact_name: str,
        version: str,
        policy_mode: str,
        entrypoint: str,
        scene_artifact_id: Optional[int],
        steps: int,
        public_base_url: str,
    ) -> tuple[PolicyArtifact, ValidationJob]:
        clean_name = artifact_name.strip()
        clean_ep = entrypoint.strip()
        if not clean_name:
            raise ResourceError(400, "INVALID_NAME", "冻结策略名称不能为空")
        if ":" not in clean_ep:
            raise ResourceError(400, "INVALID_ENTRYPOINT", "entrypoint 必须为 module:ClassName 格式")
        try:
            mode_enum = PolicyMode(policy_mode)
        except ValueError:
            raise ResourceError(400, "INVALID_MODE", f"不支持的控制模式：{policy_mode}")

        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            if row is None or row.status != DevContainerStatus.RUNNING:
                raise ResourceError(409, "DEV_NOT_RUNNING", "开发容器未处于 RUNNING 状态，请先唤醒容器再冻结")
            if row.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权冻结他人的开发容器")
            edge_b_host = row.edge_b_host
            robot_model = row.robot_model
            base_image_id = row.base_image_id
            owner_id = row.user_id

        data = await _send_b_dev_rpc(
            edge_b_host,
            settings.edge_b_port,
            {
                "type": "dev_freeze",
                "container_id": container_id,
                "artifact_name": clean_name,
                "entrypoint": clean_ep,
                "policy_mode": mode_enum.value,
                "robot_model": robot_model,
            },
            expect_event="dev_frozen",
            timeout_s=90.0,
        )

        sha256 = str(data.get("sha256") or "").strip()
        bundle_url = str(data.get("bundle_url") or "").strip()
        frozen_image_id = str(data.get("frozen_image_id") or "").strip() or None
        if not sha256 or not bundle_url:
            raise ResourceError(502, "INVALID_FREEZE_RESPONSE", "B 端 dev_frozen 响应缺少 sha256 或 bundle_url")

        with SessionLocal() as db:
            scene: Optional[SceneArtifact] = None
            if scene_artifact_id is not None:
                scene = db.get(SceneArtifact, scene_artifact_id)
                if scene is None:
                    raise ResourceError(404, "SCENE_NOT_FOUND", "指定的场景包不存在")

            art = PolicyArtifact(
                user_id=owner_id,
                name=clean_name,
                version=version.strip() or "v1.0.0",
                robot_model=robot_model,
                image_id=base_image_id,
                frozen_image_id=frozen_image_id,
                policy_mode=mode_enum,
                source_type="dev_freeze",
                dev_container_id=container_id,
                file_url=bundle_url,
                sha256=sha256,
                entrypoint=clean_ep,
                verified=False,
                sim_verified=False,
            )
            db.add(art)
            c_row = db.get(DevContainer, container_id)
            if c_row is not None:
                c_row.last_active_at = utcnow()
            db.commit()
            db.refresh(art)

        base = public_base_url.rstrip("/")
        code_url = art.file_url if art.file_url.startswith("http") else f"{base}{art.file_url}"
        scene_url = (
            (scene.file_url if scene.file_url.startswith("http") else f"{base}{scene.file_url}")
            if scene is not None
            else None
        )

        # 冻结后自动进入无头冒烟验签流水线 (validate)
        job = validation_manager.start_job(
            policy=art,
            scene=scene,
            username=user.username,
            code_url=code_url,
            scene_url=scene_url,
            steps=steps,
        )
        station_logger.info(
            "dev_container=%s event=frozen policy_id=%d sha256=%s job_id=%s",
            container_id,
            art.id,
            sha256[:12],
            job.job_id,
        )
        return art, job

    def resolve_proxy_target(self, container_id: str, user: AuthUser) -> tuple[str, int]:
        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            if row is None or row.status != DevContainerStatus.RUNNING or not row.ide_port:
                raise ResourceError(404, "DEV_NOT_RUNNING", "开发容器未运行或 IDE 端口未就绪")
            if row.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权访问他人的开发容器 IDE")
            row.last_active_at = utcnow()
            db.commit()
            return row.edge_b_host, int(row.ide_port)


dev_container_manager = DevContainerManager()
