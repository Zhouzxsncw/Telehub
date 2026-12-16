"""
TeleHub v2.1+ 云端开发容器（Dev Container）生命周期、单网关鉴权路由、双层配额与孤儿对账管理器
- 方案 B：B 端单网关 (:8770) 按 /dev-env/<container_id>/* 路由至 telehub-dev-net 内部容器 :8080
- 鉴权：A 端反代 / Nginx auth_request 注入 X-TeleHub-Dev-Token，B 端网关校验通过后转发（容器内 --auth none）
- 限流：单用户 1 运行 / 2 总数，B 节点全局 3 运行；默认 CPU-only；单卷 100 GB 监控
- 回收：30 分钟空闲自动休眠 (dev_stop) + 7 天僵尸自动销毁 (dev_destroy) + 5 分钟 dev_list 孤儿对账
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import secrets
from typing import Any, Optional
from uuid import uuid4

from sqlalchemy import func, select
import websockets

from .auth import AuthUser
from .catalog import DEFAULT_BASE_IMAGE_ID, ROBOT_MODEL_IDS, SELECTABLE_BASE_IMAGE_IDS
from .config import settings
from .db import SessionLocal
from .models import (
    DevContainer,
    DevContainerStatus,
    DevRuntimeRevision,
    PolicyArtifact,
    PolicyMode,
    SceneArtifact,
    SimTier,
    User,
    UserRole,
    utcnow,
)
from .resource_manager import ResourceError, resource_manager
from .station_logger import station_logger
from .validation_manager import ValidationJob, validation_manager


@dataclass
class DevProxyTarget:
    container_id: str
    edge_b_host: str
    gateway_port: int
    route_path: str
    access_token: str
    legacy_ide_port: Optional[int] = None

    @property
    def upstream_http_base(self) -> str:
        if self.route_path:
            return f"http://{self.edge_b_host}:{self.gateway_port}"
        return f"http://{self.edge_b_host}:{self.legacy_ide_port or self.gateway_port}"

    @property
    def upstream_ws_base(self) -> str:
        if self.route_path:
            return f"ws://{self.edge_b_host}:{self.gateway_port}"
        return f"ws://{self.edge_b_host}:{self.legacy_ide_port or self.gateway_port}"


def _ts(dt: Optional[datetime]) -> Optional[float]:
    return dt.timestamp() if dt else None


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


async def _send_b_dev_rpc(
    edge_b_host: str,
    edge_b_port: int,
    payload: dict[str, Any],
    expect_events: tuple[str, ...],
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
                    raise ResourceError(504, "EDGE_TIMEOUT", f"等待 B 端返回 {expect_events[0]} 超时")
                raw = await asyncio.wait_for(ws.recv(), timeout=rem)
                if isinstance(raw, bytes):
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if msg.get("type") == "event" and msg.get("event") in expect_events:
                    return msg.get("data") if isinstance(msg.get("data"), dict) else {}
                if msg.get("type") in expect_events:
                    return msg
                if msg.get("type") == "event" and msg.get("event") in ("dev_error", "bad_message"):
                    ev_data = msg.get("data") if isinstance(msg.get("data"), dict) else {}
                    if msg.get("event") == "bad_message" and ev_data.get("got"):
                        raise ResourceError(
                            502,
                            "EDGE_DEV_UNSUPPORTED",
                            f"B 端暂未实现指令 {ev_data['got']}（返回 bad_message），请确认 B 端已完成 P2.3 dev_start/dev_stop/dev_destroy/dev_freeze 适配",
                        )
                    detail = str(ev_data.get("detail") or ev_data.get("reason") or msg.get("event"))
                    raise ResourceError(502, "EDGE_DEV_ERROR", f"B 端开发容器操作失败：{detail}")
                if msg.get("type") == "error":
                    detail = str(msg.get("message") or msg.get("detail") or "B 端返回错误")
                    raise ResourceError(502, "EDGE_DEV_ERROR", detail)
    except ResourceError:
        raise
    except Exception as exc:
        raise ResourceError(502, "EDGE_UNREACHABLE", f"无法连接 B 端 ({url}) 执行开发容器操作：{exc}")


def revision_to_dict(rev: DevRuntimeRevision) -> dict[str, Any]:
    return {
        "id": rev.id,
        "container_id": rev.container_id,
        "user_id": rev.user_id,
        "robot_model": rev.robot_model,
        "policy_mode": rev.policy_mode.value,
        "entrypoint": rev.entrypoint,
        "service_port": int(rev.service_port),
        "service_instance_id": rev.service_instance_id,
        "code_sha256": rev.code_sha256,
        "model_version": rev.model_version,
        "env_hash": rev.env_hash,
        "scene_version": rev.scene_version,
        "slots": rev.slots or {},
        "check_passed": bool(rev.check_passed),
        "check_report": rev.check_report,
        "sim_verified": bool(rev.sim_verified),
        "sim_verified_at": _ts(rev.sim_verified_at),
        "sim_session_id": rev.sim_session_id,
        "created_at": _ts(rev.created_at),
        "updated_at": _ts(rev.updated_at),
    }


def container_to_dict(
    row: DevContainer,
    owner_name: str,
    latest_revision: Optional[DevRuntimeRevision] = None,
) -> dict[str, Any]:
    is_running = row.status == DevContainerStatus.RUNNING
    route_path = row.route_path or f"/dev-env/{row.id}/"
    ide_url = f"/dev-env/{row.id}/?folder=/workspace" if is_running else None
    return {
        "id": row.id,
        "user_id": row.user_id,
        "owner": owner_name,
        "name": row.name,
        "robot_model": row.robot_model,
        "base_image_id": row.base_image_id,
        "edge_b_host": row.edge_b_host,
        "route_path": route_path,
        "ide_port": row.ide_port,
        "volume_path": row.volume_path,
        "disk_used_mb": int(row.disk_used_mb or 0),
        "disk_quota_mb": settings.dev_disk_quota_mb,
        "disk_warn_mb": settings.dev_disk_warn_mb,
        "gpu_enabled": row.gpu_enabled,
        "status": row.status.value,
        "ide_proxy_url": ide_url,
        "latest_revision": revision_to_dict(latest_revision) if latest_revision is not None else None,
        "last_active_at": _ts(row.last_active_at),
        "stopped_at": _ts(row.stopped_at),
        "created_at": _ts(row.created_at),
    }


class DevContainerManager:
    def get_quota_summary(self, user: AuthUser) -> dict[str, Any]:
        active_statuses = (DevContainerStatus.CREATING, DevContainerStatus.RUNNING)
        alive_statuses = (
            DevContainerStatus.CREATING,
            DevContainerStatus.RUNNING,
            DevContainerStatus.STOPPED,
            DevContainerStatus.ERROR,
        )
        with SessionLocal() as db:
            user_running = (
                db.execute(
                    select(func.count(DevContainer.id)).where(
                        DevContainer.user_id == user.id,
                        DevContainer.status.in_(active_statuses),
                    )
                ).scalar_one()
                or 0
            )
            user_total = (
                db.execute(
                    select(func.count(DevContainer.id)).where(
                        DevContainer.user_id == user.id,
                        DevContainer.status.in_(alive_statuses),
                    )
                ).scalar_one()
                or 0
            )
            global_running = (
                db.execute(
                    select(func.count(DevContainer.id)).where(
                        DevContainer.status.in_(active_statuses),
                    )
                ).scalar_one()
                or 0
            )
        return {
            "user_running": int(user_running),
            "user_max_running": settings.dev_max_running_per_user,
            "user_total": int(user_total),
            "user_max_total": settings.dev_max_total_per_user,
            "global_running": int(global_running),
            "global_max_running": settings.dev_max_running_global,
            "gpu_allowed": settings.dev_allow_gpu,
            "disk_quota_mb": settings.dev_disk_quota_mb,
            "disk_warn_mb": settings.dev_disk_warn_mb,
        }

    async def sweep_idle_and_zombie_containers(self) -> dict[str, int]:
        """30 分钟空闲自动休眠 (dev_stop) + 7 天 STOPPED 僵尸自动销毁 (dev_destroy)。"""
        now = utcnow()
        idle_cutoff = now - timedelta(seconds=settings.dev_idle_timeout_sec)
        zombie_cutoff = now - timedelta(seconds=settings.dev_stopped_ttl_sec)
        to_stop: list[tuple[str, str]] = []
        to_destroy: list[tuple[str, str]] = []

        with SessionLocal() as db:
            if settings.dev_idle_timeout_sec > 0:
                running = db.execute(
                    select(DevContainer).where(DevContainer.status == DevContainerStatus.RUNNING)
                ).scalars().all()
                for c in running:
                    last_act = _as_utc(c.last_active_at) or _as_utc(c.created_at)
                    if last_act is not None and last_act < idle_cutoff:
                        c.status = DevContainerStatus.STOPPED
                        c.stopped_at = now
                        to_stop.append((c.id, c.edge_b_host))

            stopped = db.execute(
                select(DevContainer).where(DevContainer.status == DevContainerStatus.STOPPED)
            ).scalars().all()
            for c in stopped:
                ref_ts = _as_utc(c.stopped_at) or _as_utc(c.last_active_at) or _as_utc(c.created_at)
                if ref_ts is not None and ref_ts < zombie_cutoff:
                    c.status = DevContainerStatus.DELETING
                    to_destroy.append((c.id, c.edge_b_host))

            if to_stop or to_destroy:
                db.commit()

        for cid, host in to_stop:
            station_logger.info("dev_container=%s event=idle_auto_stop host=%s", cid, host)
            try:
                await _send_b_dev_rpc(
                    host,
                    settings.edge_b_port,
                    {"type": "dev_stop", "container_id": cid},
                    expect_events=("dev_stopped",),
                    timeout_s=10.0,
                )
            except Exception:
                pass

        for cid, host in to_destroy:
            station_logger.info("dev_container=%s event=zombie_auto_destroy host=%s", cid, host)
            try:
                await _send_b_dev_rpc(
                    host,
                    settings.edge_b_port,
                    {"type": "dev_destroy", "container_id": cid},
                    expect_events=("dev_destroyed", "dev_stopped"),
                    timeout_s=15.0,
                )
            except Exception:
                pass
            with SessionLocal() as db:
                row = db.get(DevContainer, cid)
                if row is not None:
                    row.status = DevContainerStatus.DELETED
                    row.access_token = None
                    row.ide_port = None
                    db.commit()

        return {"auto_stopped": len(to_stop), "auto_destroyed": len(to_destroy)}

    async def reconcile_with_edge_b(self, edge_b_host: Optional[str] = None) -> dict[str, int]:
        """5 分钟及启动时执行 dev_list 孤儿容器对账与磁盘占用同步。"""
        host = edge_b_host or settings.edge_b_host
        try:
            data = await _send_b_dev_rpc(
                host,
                settings.edge_b_port,
                {"type": "dev_list"},
                expect_events=("dev_list_resp",),
                timeout_s=10.0,
            )
        except Exception as exc:
            station_logger.warning("dev_reconcile host=%s skipped=%s", host, exc)
            return {"orphans_destroyed": 0, "status_fixed": 0, "synced": 0}

        raw_list = data.get("containers")
        if not isinstance(raw_list, list):
            return {"orphans_destroyed": 0, "status_fixed": 0, "synced": 0}

        b_map: dict[str, dict[str, Any]] = {}
        for item in raw_list:
            if isinstance(item, dict) and item.get("container_id"):
                b_map[str(item["container_id"])] = item

        orphans: list[str] = []
        status_fixed = 0
        synced = 0

        with SessionLocal() as db:
            db_rows = {
                c.id: c
                for c in db.execute(
                    select(DevContainer).where(DevContainer.edge_b_host == host)
                ).scalars().all()
            }

            # 1. Check every container reported by B
            for cid, info in b_map.items():
                row = db_rows.get(cid)
                if row is None:
                    # 防止 B 端更换局域网 IP 后被误判为孤儿容器而触发 dev_destroy 销毁用户工作区：
                    # 按主键回查全表，若该容器在 DB 中仍为非 DELETED/DELETING 状态，则自动迁移其 edge_b_host
                    any_row = db.get(DevContainer, cid)
                    if any_row is not None and any_row.status not in (
                        DevContainerStatus.DELETED,
                        DevContainerStatus.DELETING,
                    ):
                        old_host = any_row.edge_b_host
                        any_row.edge_b_host = host
                        db_rows[cid] = any_row
                        row = any_row
                        status_fixed += 1
                        station_logger.warning(
                            "dev_reconcile event=migrate_host container_id=%s old_host=%s new_host=%s",
                            cid,
                            old_host,
                            host,
                        )
                if row is None or row.status in (DevContainerStatus.DELETED, DevContainerStatus.DELETING):
                    orphans.append(cid)
                    continue

                if info.get("disk_used_mb") is not None:
                    row.disk_used_mb = max(0, int(info["disk_used_mb"]))
                    synced += 1

                b_status = str(info.get("status") or "").upper()
                if row.status == DevContainerStatus.RUNNING and b_status not in ("RUNNING", "UP"):
                    row.status = DevContainerStatus.STOPPED
                    row.stopped_at = row.stopped_at or utcnow()
                    status_fixed += 1

            # 2. Check DB RUNNING rows that disappeared on B
            for cid, row in db_rows.items():
                if row.status == DevContainerStatus.RUNNING and cid not in b_map:
                    row.status = DevContainerStatus.ERROR
                    row.stopped_at = row.stopped_at or utcnow()
                    status_fixed += 1

            db.commit()

        # 3. Actively reap orphans on B
        for cid in orphans:
            station_logger.warning("dev_reconcile event=reap_orphan container_id=%s host=%s", cid, host)
            try:
                await _send_b_dev_rpc(
                    host,
                    settings.edge_b_port,
                    {"type": "dev_destroy", "container_id": cid},
                    expect_events=("dev_destroyed", "dev_stopped"),
                    timeout_s=15.0,
                )
            except Exception:
                pass
            with SessionLocal() as db:
                row = db.get(DevContainer, cid)
                if row is not None and row.status == DevContainerStatus.DELETING:
                    row.status = DevContainerStatus.DELETED
                    row.access_token = None
                    db.commit()

        return {
            "orphans_destroyed": len(orphans),
            "status_fixed": status_fixed,
            "synced": synced,
        }

    async def list_containers(self, user: AuthUser) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        await self.sweep_idle_and_zombie_containers()
        with SessionLocal() as db:
            stmt = (
                select(DevContainer, User.username)
                .join(User, DevContainer.user_id == User.id)
                .where(DevContainer.status != DevContainerStatus.DELETED)
                .order_by(DevContainer.created_at.desc())
            )
            if user.role != UserRole.ADMIN:
                stmt = stmt.where(DevContainer.user_id == user.id)
            rows = db.execute(stmt).all()
            cids = [c.id for c, _ in rows]
            latest_map: dict[str, DevRuntimeRevision] = {}
            if cids:
                revs = db.execute(
                    select(DevRuntimeRevision)
                    .where(DevRuntimeRevision.container_id.in_(cids))
                    .order_by(DevRuntimeRevision.created_at.desc())
                ).scalars().all()
                for r in revs:
                    if r.container_id not in latest_map:
                        latest_map[r.container_id] = r
            items = [container_to_dict(c, uname, latest_map.get(c.id)) for c, uname in rows]
        return items, self.get_quota_summary(user)

    @staticmethod
    def _build_container_env(cid: str, token: str, api_public_url: Optional[str]) -> dict[str, str]:
        api_base = (settings.api_public_url or api_public_url or "http://127.0.0.1:8000").rstrip("/")
        return {
            "TELEHUB_API_URL": api_base,
            "TELEHUB_CONTAINER_ID": cid,
            "TELEHUB_DEV_TOKEN": token,
            "TELEHUB_POLICY_PORT": str(settings.dev_policy_port),
            "TELEHUB_WEB_URL": settings.web_base_url.rstrip("/"),
        }

    async def create_and_start(
        self,
        *,
        user: AuthUser,
        name: str,
        robot_model: str,
        base_image_id: str,
        gpu_enabled: bool = True,
        api_public_url: Optional[str] = None,
    ) -> dict[str, Any]:
        if robot_model not in ROBOT_MODEL_IDS:
            raise ResourceError(400, "INVALID_ROBOT", f"不支持的机型：{robot_model}")
        if base_image_id not in SELECTABLE_BASE_IMAGE_IDS:
            raise ResourceError(
                400,
                "INVALID_IMAGE",
                f"不支持的开发容器基础镜像：{base_image_id}（请基于 {DEFAULT_BASE_IMAGE_ID} 构建；mvp/b-edge:sonic-v1.2-slim-bundle-20261211 为路线 1 常驻容器 b-edge-real 专用）",
            )
        if gpu_enabled and not settings.dev_allow_gpu:
            raise ResourceError(
                403,
                "DEV_GPU_DISABLED",
                "开发容器默认 CPU-only（严禁抢占 4090 真机显存）；模型推理与验证请提交冻结至冒烟/云仿真池",
            )

        quota = self.get_quota_summary(user)
        if quota["user_total"] >= quota["user_max_total"]:
            raise ResourceError(
                409,
                "DEV_QUOTA_USER_TOTAL",
                f"已达单用户容器总数上限 ({quota['user_total']}/{quota['user_max_total']})，请先销毁旧容器释放磁盘空间",
            )
        if quota["user_running"] >= quota["user_max_running"]:
            raise ResourceError(
                409,
                "DEV_QUOTA_USER_RUNNING",
                f"已达单用户同时运行上限 ({quota['user_running']}/{quota['user_max_running']})，请先休眠当前运行中的容器",
            )
        if quota["global_running"] >= quota["global_max_running"]:
            raise ResourceError(
                409,
                "DEV_QUOTA_GLOBAL_RUNNING",
                f"边缘节点开发容器全局并发已满 ({quota['global_running']}/{quota['global_max_running']})，请稍后再试",
            )

        cid = f"dev_u{user.id}_{uuid4().hex[:6]}"
        edge_b_host = settings.edge_b_host
        clean_name = name.strip() or f"{robot_model} 开发容器"
        gen_token = secrets.token_hex(16)  # 32-char hex token
        route_path = f"/dev-env/{cid}/"

        with SessionLocal() as db:
            row = DevContainer(
                id=cid,
                user_id=user.id,
                name=clean_name,
                robot_model=robot_model,
                base_image_id=base_image_id,
                edge_b_host=edge_b_host,
                route_path=route_path,
                access_token=gen_token,
                disk_used_mb=0,
                gpu_enabled=bool(gpu_enabled and settings.dev_allow_gpu),
                status=DevContainerStatus.CREATING,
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
                    "gpu_enabled": bool(gpu_enabled and settings.dev_allow_gpu),
                    "access_token": gen_token,
                    "env": self._build_container_env(cid, gen_token, api_public_url),
                    "policy_port": settings.dev_policy_port,
                },
                expect_events=("dev_ready",),
                timeout_s=45.0,
            )
        except ResourceError as exc:
            with SessionLocal() as db:
                row = db.get(DevContainer, cid)
                if row is not None:
                    # B 端未实现指令或拒绝启动时直接标记 DELETED，避免占满用户 2 个容器配额
                    row.status = (
                        DevContainerStatus.DELETED
                        if exc.code in ("EDGE_DEV_UNSUPPORTED", "EDGE_UNREACHABLE")
                        else DevContainerStatus.ERROR
                    )
                    db.commit()
            raise
        except Exception:
            with SessionLocal() as db:
                row = db.get(DevContainer, cid)
                if row is not None:
                    row.status = DevContainerStatus.ERROR
                    db.commit()
            raise

        with SessionLocal() as db:
            row = db.get(DevContainer, cid)
            assert row is not None
            row.route_path = str(data.get("route_path") or route_path)
            if data.get("access_token"):
                row.access_token = str(data["access_token"])
            row.ide_port = int(data["ide_port"]) if data.get("ide_port") else None
            row.volume_path = str(data.get("volume_path") or f"/data/telehub/workspaces/{cid}")
            if data.get("disk_used_mb") is not None:
                row.disk_used_mb = max(0, int(data["disk_used_mb"]))
            row.status = DevContainerStatus.RUNNING
            row.stopped_at = None
            row.last_active_at = utcnow()
            db.commit()
            db.refresh(row)
            station_logger.info(
                "dev_container=%s event=started user=%s route=%s disk_mb=%d",
                cid,
                user.username,
                row.route_path,
                row.disk_used_mb,
            )
            return container_to_dict(row, user.username)

    async def resume_container(
        self,
        container_id: str,
        user: AuthUser,
        api_public_url: Optional[str] = None,
    ) -> dict[str, Any]:
        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            if row is None or row.status in (DevContainerStatus.DELETED, DevContainerStatus.DELETING):
                raise ResourceError(404, "DEV_NOT_FOUND", "开发容器不存在或已销毁")
            if row.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权操作他人的开发容器")
            if row.status == DevContainerStatus.RUNNING:
                owner = db.get(User, row.user_id)
                return container_to_dict(row, owner.username if owner else user.username)

            edge_b_host = row.edge_b_host
            image_id = row.base_image_id
            robot_model = row.robot_model
            gpu_enabled = bool(row.gpu_enabled and settings.dev_allow_gpu)
            owner_id = row.user_id
            token = row.access_token or secrets.token_hex(16)

        # Enforce running quotas before waking up
        quota = self.get_quota_summary(user)
        if quota["user_running"] >= quota["user_max_running"]:
            raise ResourceError(
                409,
                "DEV_QUOTA_USER_RUNNING",
                f"已达单用户同时运行上限 ({quota['user_running']}/{quota['user_max_running']})，请先休眠其他容器",
            )
        if quota["global_running"] >= quota["global_max_running"]:
            raise ResourceError(
                409,
                "DEV_QUOTA_GLOBAL_RUNNING",
                f"节点全局并发已满 ({quota['global_running']}/{quota['global_max_running']})，请稍后再试",
            )

        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            assert row is not None
            row.status = DevContainerStatus.CREATING
            row.access_token = token
            db.commit()

        try:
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
                    "access_token": token,
                    "env": self._build_container_env(container_id, token, api_public_url),
                    "policy_port": settings.dev_policy_port,
                },
                expect_events=("dev_ready",),
                timeout_s=45.0,
            )
        except Exception:
            with SessionLocal() as db:
                row = db.get(DevContainer, container_id)
                if row is not None:
                    row.status = DevContainerStatus.STOPPED
                    db.commit()
            raise

        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            assert row is not None
            row.route_path = str(data.get("route_path") or row.route_path or f"/dev-env/{container_id}/")
            if data.get("access_token"):
                row.access_token = str(data["access_token"])
            row.ide_port = int(data["ide_port"]) if data.get("ide_port") else row.ide_port
            row.volume_path = str(data.get("volume_path") or row.volume_path or f"/data/telehub/workspaces/{container_id}")
            if data.get("disk_used_mb") is not None:
                row.disk_used_mb = max(0, int(data["disk_used_mb"]))
            row.status = DevContainerStatus.RUNNING
            row.stopped_at = None
            row.last_active_at = utcnow()
            db.commit()
            db.refresh(row)
            owner = db.get(User, row.user_id)
            return container_to_dict(row, owner.username if owner else user.username)

    async def stop_container(self, container_id: str, user: AuthUser) -> dict[str, Any]:
        """休眠容器（docker stop）：释放 CPU/内存与运行名额，保留 100 GB /workspace 数据。"""
        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            if row is None or row.status == DevContainerStatus.DELETED:
                raise ResourceError(404, "DEV_NOT_FOUND", "开发容器不存在或已销毁")
            if row.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权操作他人的开发容器")
            edge_b_host = row.edge_b_host

        try:
            await _send_b_dev_rpc(
                edge_b_host,
                settings.edge_b_port,
                {"type": "dev_stop", "container_id": container_id},
                expect_events=("dev_stopped",),
                timeout_s=15.0,
            )
        except ResourceError:
            pass

        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            assert row is not None
            row.status = DevContainerStatus.STOPPED
            row.stopped_at = utcnow()
            db.commit()
            db.refresh(row)
            owner = db.get(User, row.user_id)
            return container_to_dict(row, owner.username if owner else user.username)

    async def destroy_container(self, container_id: str, user: AuthUser) -> dict[str, Any]:
        """彻底销毁容器（docker rm -f + 删除 /workspace 卷），释放磁盘与用户总数配额。"""
        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            if row is None:
                raise ResourceError(404, "DEV_NOT_FOUND", "开发容器不存在")
            if row.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权销毁他人的开发容器")
            edge_b_host = row.edge_b_host
            row.status = DevContainerStatus.DELETING
            db.commit()

        try:
            await _send_b_dev_rpc(
                edge_b_host,
                settings.edge_b_port,
                {"type": "dev_destroy", "container_id": container_id},
                expect_events=("dev_destroyed", "dev_stopped"),
                timeout_s=20.0,
            )
        except ResourceError:
            # 即使 B 端暂时失联，状态保持 DELETING，后续 5 分钟对账会自动补刀销毁；
            # 但为了明确反馈给前端或支持单机清理，我们记录日志并标记 DELETED（若需严格等 B 确认可留 DELETING）
            station_logger.warning("dev_container=%s event=destroy_b_unreachable_will_reconcile", container_id)

        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            assert row is not None
            row.status = DevContainerStatus.DELETED
            row.access_token = None
            row.ide_port = None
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
            if int(row.disk_used_mb or 0) >= settings.dev_disk_quota_mb:
                raise ResourceError(
                    400,
                    "DEV_DISK_QUOTA_EXCEEDED",
                    f"容器磁盘占用已达上限 ({row.disk_used_mb} MB / {settings.dev_disk_quota_mb} MB)，请清理临时文件后再冻结",
                )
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
            expect_events=("dev_frozen",),
            timeout_s=120.0,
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

    def resolve_proxy_target(self, container_id: str, user: AuthUser) -> DevProxyTarget:
        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            if row is None or row.status != DevContainerStatus.RUNNING:
                raise ResourceError(404, "DEV_NOT_RUNNING", "开发容器未运行，请先唤醒容器")
            if row.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权访问他人的开发容器 IDE")
            row.last_active_at = utcnow()
            db.commit()
            return DevProxyTarget(
                container_id=row.id,
                edge_b_host=row.edge_b_host,
                gateway_port=settings.edge_b_dev_gateway_port,
                route_path=row.route_path or f"/dev-env/{row.id}/",
                access_token=row.access_token or "",
                legacy_ide_port=row.ide_port,
            )

    # ==================== MVP dev_live: 容器直连运行版本与统一 CLI 联动 ====================

    def verify_dev_token(self, container_id: str, dev_token: str) -> AuthUser:
        clean_tok = (dev_token or "").strip()
        if not clean_tok:
            raise ResourceError(401, "DEV_TOKEN_MISSING", "缺少 X-TeleHub-Dev-Token")
        with SessionLocal() as db:
            row = db.get(DevContainer, container_id)
            if row is None or row.status != DevContainerStatus.RUNNING:
                raise ResourceError(404, "DEV_NOT_RUNNING", "开发容器不存在或未运行")
            if not row.access_token or not secrets.compare_digest(row.access_token, clean_tok):
                raise ResourceError(401, "DEV_TOKEN_INVALID", "开发容器 Token 校验失败")
            owner = db.get(User, row.user_id)
            if owner is None:
                raise ResourceError(404, "USER_NOT_FOUND", "容器所属用户不存在")
            row.last_active_at = utcnow()
            db.commit()
            return AuthUser(id=owner.id, username=owner.username, role=owner.role)

    async def probe_dev_runtime(
        self,
        edge_b_host: str,
        edge_b_port: int,
        container_id: str,
        port: int = 6000,
    ) -> dict[str, Any]:
        """向 B 端请求实时探测容器内策略服务 `/health` 当前运行版本指纹。"""
        try:
            data = await _send_b_dev_rpc(
                edge_b_host,
                edge_b_port,
                {
                    "type": "dev_runtime_probe",
                    "container_id": container_id,
                    "port": int(port),
                },
                expect_events=("dev_runtime_probe_resp",),
                timeout_s=8.0,
            )
            return data if isinstance(data, dict) else {"healthy": False, "detail": "B 端返回无效探测结果"}
        except ResourceError as exc:
            return {"healthy": False, "detail": exc.message, "error_code": exc.code}

    async def probe_revision_runtime(self, revision_id: str) -> dict[str, Any]:
        with SessionLocal() as db:
            rev = db.get(DevRuntimeRevision, revision_id)
            if rev is None:
                raise ResourceError(404, "DEV_REVISION_NOT_FOUND", "指定的开发容器运行版本不存在")
            container = db.get(DevContainer, rev.container_id)
            if container is None or container.status != DevContainerStatus.RUNNING:
                raise ResourceError(409, "DEV_NOT_RUNNING", "关联开发容器未运行，无法核验运行版本")
            host = container.edge_b_host
            cid = container.id
            port = int(rev.service_port or settings.dev_policy_port)
        return await self.probe_dev_runtime(host, settings.edge_b_port, cid, port)

    def list_revisions(self, container_id: str, user: AuthUser) -> list[dict[str, Any]]:
        with SessionLocal() as db:
            container = db.get(DevContainer, container_id)
            if container is None:
                raise ResourceError(404, "DEV_NOT_FOUND", "开发容器不存在")
            if container.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权查看他人的开发容器记录")
            rows = db.execute(
                select(DevRuntimeRevision)
                .where(DevRuntimeRevision.container_id == container_id)
                .order_by(DevRuntimeRevision.created_at.desc())
                .limit(20)
            ).scalars().all()
            return [revision_to_dict(r) for r in rows]

    def get_revision(self, revision_id: str, user: AuthUser) -> dict[str, Any]:
        with SessionLocal() as db:
            rev = db.get(DevRuntimeRevision, revision_id)
            if rev is None:
                raise ResourceError(404, "DEV_REVISION_NOT_FOUND", "开发容器运行版本不存在")
            if rev.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权查看他人的运行版本")
            return revision_to_dict(rev)

    def record_check_report(
        self,
        *,
        container_id: str,
        user: AuthUser,
        policy_mode: str,
        entrypoint: str,
        code_sha256: str,
        model_version: str,
        env_hash: str,
        scene_version: str,
        slots: Optional[dict[str, Any]],
        service_port: int,
        check_passed: bool,
        check_report: Optional[dict[str, Any]],
        service_instance_id: Optional[str] = None,
    ) -> dict[str, Any]:
        clean_ep = entrypoint.strip()
        clean_code_sha = code_sha256.strip()
        if not clean_ep or ":" not in clean_ep:
            raise ResourceError(400, "INVALID_ENTRYPOINT", "entrypoint 必须为 module:ClassName 格式")
        if not clean_code_sha:
            raise ResourceError(400, "INVALID_CODE_HASH", "code_sha256 不能为空")
        try:
            mode_enum = PolicyMode(policy_mode)
        except ValueError:
            raise ResourceError(400, "INVALID_MODE", f"不支持的控制模式：{policy_mode}")

        with SessionLocal() as db:
            container = db.get(DevContainer, container_id)
            if container is None or container.status != DevContainerStatus.RUNNING:
                raise ResourceError(409, "DEV_NOT_RUNNING", "开发容器未处于 RUNNING 状态")
            if container.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权操作他人的开发容器")

            rev_id = f"rev_{uuid4().hex[:10]}"
            now = utcnow()
            rev = DevRuntimeRevision(
                id=rev_id,
                container_id=container.id,
                user_id=container.user_id,
                robot_model=container.robot_model,
                policy_mode=mode_enum,
                entrypoint=clean_ep,
                service_port=int(service_port or settings.dev_policy_port),
                service_instance_id=(service_instance_id or "").strip() or None,
                code_sha256=clean_code_sha,
                model_version=(model_version or "none").strip(),
                env_hash=(env_hash or "unknown").strip(),
                scene_version=(scene_version or "default").strip(),
                slots=slots or {},
                check_passed=bool(check_passed),
                check_report=check_report or {},
                sim_verified=False,
                created_at=now,
                updated_at=now,
            )
            db.add(rev)
            container.last_active_at = now
            db.commit()
            db.refresh(rev)
            station_logger.info(
                "dev_container=%s event=check_report rev=%s passed=%s code=%s model=%s",
                container.id,
                rev.id,
                rev.check_passed,
                rev.code_sha256[:12],
                rev.model_version[:24],
            )
            return revision_to_dict(rev)

    def launch_sim_from_dev(
        self,
        *,
        container_id: str,
        user: AuthUser,
        service_instance_id: str,
        code_sha256: str,
        model_version: str,
        env_hash: str,
        policy_mode: str,
        entrypoint: str,
        scene_version: str,
        slots: Optional[dict[str, Any]],
        service_port: int,
        revision_id: Optional[str] = None,
        web_base_url: Optional[str] = None,
    ) -> dict[str, Any]:
        clean_inst = (service_instance_id or "").strip()
        if not clean_inst:
            raise ResourceError(400, "MISSING_INSTANCE_ID", "必须提供活跃策略服务的 service_instance_id")

        with SessionLocal() as db:
            container = db.get(DevContainer, container_id)
            if container is None or container.status != DevContainerStatus.RUNNING:
                raise ResourceError(409, "DEV_NOT_RUNNING", "开发容器未运行")
            if container.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权操作他人的开发容器")

            rev: Optional[DevRuntimeRevision] = None
            if revision_id:
                rev = db.get(DevRuntimeRevision, revision_id)
                if rev is not None and rev.container_id != container.id:
                    rev = None
            if rev is None:
                rev = db.execute(
                    select(DevRuntimeRevision)
                    .where(
                        DevRuntimeRevision.container_id == container.id,
                        DevRuntimeRevision.check_passed.is_(True),
                    )
                    .order_by(DevRuntimeRevision.created_at.desc())
                    .limit(1)
                ).scalar_one_or_none()

            if rev is None or not rev.check_passed:
                raise ResourceError(
                    409,
                    "DEV_CHECK_REQUIRED",
                    "请先运行 `telehub check` 并自检通过后再启动云仿真",
                )

            # 核对代码/模型/依赖/模式是否与刚通过 check 的版本一致（场景允许用户在 sim 时指定并绑定）
            diffs: list[str] = []
            for fname, expected, actual in [
                ("code_sha256", rev.code_sha256, code_sha256),
                ("model_version", rev.model_version, model_version),
                ("env_hash", rev.env_hash, env_hash),
                ("policy_mode", rev.policy_mode.value, policy_mode),
                ("entrypoint", rev.entrypoint, entrypoint),
            ]:
                if str(actual or "").strip() != str(expected or "").strip():
                    diffs.append(fname)
            if diffs:
                raise ResourceError(
                    409,
                    "DEV_CHECK_STALE",
                    f"检测到 {', '.join(diffs)} 在自检后发生变更，请先重新运行 `telehub check`",
                    details={"changed_fields": diffs},
                )

            # 绑定本次实际跑云仿真的运行实例与场景版本；若运行实例或场景变更，须重新完成仿真验收
            clean_scene = (scene_version or rev.scene_version or "default").strip()
            if (
                rev.service_instance_id != clean_inst
                or rev.scene_version != clean_scene
                or int(rev.service_port) != int(service_port or settings.dev_policy_port)
            ):
                rev.service_instance_id = clean_inst
                rev.scene_version = clean_scene
                rev.service_port = int(service_port or settings.dev_policy_port)
                if slots is not None:
                    rev.slots = slots
                rev.sim_verified = False
                rev.sim_verified_at = None
                rev.sim_session_id = None
            rev.updated_at = utcnow()
            container.last_active_at = utcnow()
            db.commit()
            db.refresh(rev)
            rev_dict = revision_to_dict(rev)
            edge_b_host = container.edge_b_host
            robot_model = rev.robot_model

        sim = resource_manager.create_sim_session(
            user=user,
            robot_model=robot_model,
            tier=SimTier.HEAVY,
            edge_b_host=edge_b_host,
            dev_revision_id=rev_dict["id"],
        )
        wbase = (web_base_url or settings.web_base_url).rstrip("/")
        sim_url = f"{wbase}/m/workspace?route=sim&session={sim.session_id}&dev_rev={rev_dict['id']}"
        return {
            "ok": True,
            "session_id": sim.session_id,
            "revision": rev_dict,
            "sim_url": sim_url,
        }

    def mark_revision_sim_verified(
        self,
        *,
        revision_id: str,
        user: AuthUser,
        sim_session_id: Optional[str] = None,
    ) -> dict[str, Any]:
        with SessionLocal() as db:
            rev = db.get(DevRuntimeRevision, revision_id)
            if rev is None:
                raise ResourceError(404, "DEV_REVISION_NOT_FOUND", "开发容器运行版本不存在")
            if rev.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权确认他人的开发容器运行版本")
            if not rev.check_passed:
                raise ResourceError(
                    409,
                    "DEV_CHECK_REQUIRED",
                    "请先提交通过 `telehub check` 自检报告后再确认仿真通过",
                )
            if not rev.service_instance_id:
                raise ResourceError(
                    409,
                    "DEV_INSTANCE_UNBOUND",
                    "该版本尚未通过 `telehub sim` 绑定实际运行的策略服务实例",
                )
            now = utcnow()
            rev.sim_verified = True
            rev.sim_verified_at = now
            if sim_session_id:
                rev.sim_session_id = sim_session_id
            rev.updated_at = now
            db.commit()
            db.refresh(rev)
            station_logger.info(
                "dev_container=%s event=dev_rev_sim_verified rev=%s inst=%s session=%s",
                rev.container_id,
                rev.id,
                rev.service_instance_id,
                rev.sim_session_id or "-",
            )
            return revision_to_dict(rev)

    def launch_real_from_dev(
        self,
        *,
        container_id: str,
        user: AuthUser,
        service_instance_id: str,
        code_sha256: str,
        model_version: str,
        env_hash: str,
        policy_mode: str,
        scene_version: Optional[str] = None,
        revision_id: Optional[str] = None,
        station_id: Optional[str] = None,
        web_base_url: Optional[str] = None,
    ) -> dict[str, Any]:
        with SessionLocal() as db:
            container = db.get(DevContainer, container_id)
            if container is None or container.status != DevContainerStatus.RUNNING:
                raise ResourceError(409, "DEV_NOT_RUNNING", "开发容器未运行")
            if container.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权操作他人的开发容器")

            rev: Optional[DevRuntimeRevision] = None
            if revision_id:
                rev = db.get(DevRuntimeRevision, revision_id)
                if rev is not None and rev.container_id != container.id:
                    rev = None
            if rev is None:
                rev = db.execute(
                    select(DevRuntimeRevision)
                    .where(
                        DevRuntimeRevision.container_id == container.id,
                        DevRuntimeRevision.sim_verified.is_(True),
                    )
                    .order_by(DevRuntimeRevision.sim_verified_at.desc())
                    .limit(1)
                ).scalar_one_or_none()

            if rev is None or not rev.sim_verified:
                raise ResourceError(
                    403,
                    "DEV_SIM_VERIFY_REQUIRED",
                    "当前容器尚无已通过云仿真验收的版本，请先运行 `telehub sim` 并在网页端确认仿真通过",
                )

            diffs: list[str] = []
            checks = [
                ("service_instance_id", rev.service_instance_id, service_instance_id),
                ("code_sha256", rev.code_sha256, code_sha256),
                ("model_version", rev.model_version, model_version),
                ("env_hash", rev.env_hash, env_hash),
                ("policy_mode", rev.policy_mode.value, policy_mode),
            ]
            if scene_version:
                checks.append(("scene_version", rev.scene_version, scene_version))
            for fname, expected, actual in checks:
                if str(actual or "").strip() != str(expected or "").strip():
                    diffs.append(fname)
            if diffs:
                raise ResourceError(
                    409,
                    "DEV_RUNTIME_MISMATCH",
                    f"当前运行指纹与云仿真验收版本不一致 ({', '.join(diffs)})，请先重跑 `telehub check` 与 `telehub sim` 验收后再上真机",
                    details={"changed_fields": diffs, "revision_id": rev.id},
                )
            rev_dict = revision_to_dict(rev)

        wbase = (web_base_url or settings.web_base_url).rstrip("/")
        qs = f"route=real&dev_rev={rev_dict['id']}"
        if station_id:
            qs += f"&station={station_id.strip()}"
        real_url = f"{wbase}/m/workspace?{qs}"
        return {
            "ok": True,
            "revision": rev_dict,
            "real_url": real_url,
            "note": "请在浏览器打开链接选择空闲物理工位；申请真机租约时平台将实时向 B 端二次核验容器运行指纹。",
        }


dev_container_manager = DevContainerManager()
