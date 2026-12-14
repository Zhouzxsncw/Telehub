"""
TeleHub v2.0 双层持久化资源调度器：
- Layer 1 (Sim Pool): `sim_sessions` 多用户并发算力池（轻量档 light / 重型档 heavy 显存配额），不占用真机工位锁。
- Layer 2 (Real Station Pool): `stations` + `station_leases` 物理真机工位 1:1 排他互斥锁（DB 部分唯一索引 + 空闲自动回收）。
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import time
from typing import Optional
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .auth import AuthUser
from .config import settings
from .db import SessionLocal
from .edge_probe import EdgeReadiness, probe_edge_b
from .models import (
    DevContainer,
    DevContainerStatus,
    DevRuntimeRevision,
    LeaseStatus,
    PolicyArtifact,
    SceneArtifact,
    SessionStatus,
    SimSession,
    SimTier,
    Station,
    StationLease,
    StationOpsStatus,
    User,
    UserRole,
    UserSimClearance,
    utcnow,
)
from .station_logger import station_logger


class ResourceError(Exception):
    def __init__(self, status_code: int, code: str, message: str, details: Optional[dict] = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


@dataclass(frozen=True)
class ActiveWsSession:
    kind: str  # "sim" | "real"
    session_id: str
    user_id: int
    username: str
    edge_b_host: str
    edge_b_port: int
    orin_host: Optional[str] = None
    station_id: Optional[str] = None
    policy_artifact_id: Optional[int] = None
    scene_artifact_id: Optional[int] = None
    dev_revision_id: Optional[str] = None


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _ts(dt: Optional[datetime]) -> Optional[float]:
    u = _as_utc(dt)
    return u.timestamp() if u is not None else None


class ResourceManager:
    DEFAULT_STATION_ID = "station-g1-01"
    PROBE_CACHE_TTL_S = 10.0

    def __init__(self) -> None:
        self._probe_cache: dict[str, EdgeReadiness] = {}
        self._probe_lock = asyncio.Lock()

    # ==================== B 端实时就绪探测（带短缓存） ====================

    async def get_readiness(self, station: Station, force: bool = False) -> EdgeReadiness:
        key = f"{station.edge_b_host}:{station.edge_b_port}"
        cached = self._probe_cache.get(key)
        now = time.time()
        if not force and cached is not None and (now - cached.checked_at) < self.PROBE_CACHE_TTL_S:
            return cached

        async with self._probe_lock:
            cached = self._probe_cache.get(key)
            now = time.time()
            if not force and cached is not None and (now - cached.checked_at) < self.PROBE_CACHE_TTL_S:
                return cached
            ws_url = f"ws://{station.edge_b_host}:{station.edge_b_port}/control"
            readiness = await probe_edge_b(ws_url, timeout_s=3.0)
            self._probe_cache[key] = readiness
            station_logger.info(
                "station=%s event=probe b_online=%s sim_stack_ready=%s ready=%s latched=%s err=%s",
                station.id,
                readiness.b_online,
                readiness.sim_stack_ready,
                readiness.ready,
                readiness.latched,
                readiness.error or "-",
            )
            return readiness

    # ==================== 租约超时回收 ====================

    def _expire_stale_leases(self, db: Session) -> None:
        cutoff = utcnow() - timedelta(seconds=settings.station_idle_timeout_sec)
        active_leases = db.execute(
            select(StationLease).where(StationLease.status == LeaseStatus.ACTIVE)
        ).scalars().all()
        changed = False
        for lease in active_leases:
            last_act = _as_utc(lease.last_active_at) or _as_utc(lease.created_at)
            if last_act is not None and last_act < cutoff:
                lease.status = LeaseStatus.EXPIRED
                lease.released_at = utcnow()
                lease.release_reason = "idle_timeout"
                st = db.get(Station, lease.station_id)
                if st and st.ops_status == StationOpsStatus.IN_USE:
                    st.ops_status = StationOpsStatus.READY
                station_logger.info(
                    "station=%s event=lease_expired user_id=%d session_id=%s",
                    lease.station_id,
                    lease.user_id,
                    lease.session_id,
                )
                changed = True
        if changed:
            db.commit()

    # ==================== Layer 1: 云仿真多并发池 ====================

    def create_sim_session(
        self,
        user: AuthUser,
        robot_model: str = "g1_dex3",
        tier: SimTier = SimTier.LIGHT,
        edge_b_host: Optional[str] = None,
        policy_artifact_id: Optional[int] = None,
        scene_artifact_id: Optional[int] = None,
        dev_revision_id: Optional[str] = None,
    ) -> SimSession:
        if policy_artifact_id is not None and dev_revision_id is not None:
            raise ResourceError(
                400,
                "RUNTIME_CONFLICT",
                "policy_artifact_id 与 dev_revision_id 不可同时指定",
            )
        host = (edge_b_host or settings.edge_b_host).strip()
        with SessionLocal() as db:
            if dev_revision_id is not None:
                rev = db.get(DevRuntimeRevision, dev_revision_id)
                if rev is None:
                    raise ResourceError(404, "DEV_REVISION_NOT_FOUND", "指定的开发容器运行版本不存在")
                if rev.user_id != user.id and user.role != UserRole.ADMIN:
                    raise ResourceError(403, "FORBIDDEN", "无权使用他人的开发容器运行版本")
                if not rev.check_passed:
                    raise ResourceError(
                        409,
                        "DEV_CHECK_REQUIRED",
                        "请先在开发容器内执行 `telehub check` 并自检通过后再启动云仿真",
                    )
                container = db.get(DevContainer, rev.container_id)
                if container is None or container.status != DevContainerStatus.RUNNING:
                    raise ResourceError(409, "DEV_NOT_RUNNING", "关联开发容器未运行，请先唤醒容器")
                host = container.edge_b_host
                robot_model = rev.robot_model

            active_statuses = (SessionStatus.STARTING, SessionStatus.LIVE)
            now = utcnow()

            # 1) 自动清理长期未被浏览器连入的悬空 STARTING 会话（超过 3 分钟）
            stale_starting_cutoff = now - timedelta(seconds=180)
            stale_rows = db.execute(
                select(SimSession).where(
                    SimSession.edge_b_host == host,
                    SimSession.status == SessionStatus.STARTING,
                    SimSession.created_at < stale_starting_cutoff,
                )
            ).scalars().all()
            for stale in stale_rows:
                stale.status = SessionStatus.STOPPED
                stale.ended_at = now
                station_logger.info(
                    "pool=sim event=stale_starting_expired session_id=%s user_id=%s",
                    stale.session_id,
                    stale.user_id,
                )

            # 2) 同一用户再次通过开发容器 `telehub sim` 启动时，自动回收自己之前的旧 dev_live 会话，避免自锁 1/1
            if dev_revision_id is not None:
                prev_own_dev = db.execute(
                    select(SimSession).where(
                        SimSession.edge_b_host == host,
                        SimSession.user_id == user.id,
                        SimSession.dev_revision_id.is_not(None),
                        SimSession.status.in_(active_statuses),
                    )
                ).scalars().all()
                for prev in prev_own_dev:
                    prev.status = SessionStatus.STOPPED
                    prev.ended_at = now
                    station_logger.info(
                        "pool=sim event=superseded_by_relaunch session_id=%s user=%s new_dev_rev=%s",
                        prev.session_id,
                        user.username,
                        dev_revision_id,
                    )

            if stale_rows or (dev_revision_id is not None):
                db.flush()

            active_count = db.execute(
                select(func.count(SimSession.session_id)).where(
                    SimSession.edge_b_host == host,
                    SimSession.tier == tier,
                    SimSession.status.in_(active_statuses),
                )
            ).scalar_one()

            limit = settings.sim_max_heavy if tier == SimTier.HEAVY else settings.sim_max_light
            if active_count >= limit:
                tier_label = "重型 VLA 档" if tier == SimTier.HEAVY else "轻量仿真档"
                raise ResourceError(
                    status_code=409,
                    code="SIM_QUOTA_EXCEEDED",
                    message=f"节点 {host} 的云仿真{tier_label}已满 ({active_count}/{limit})，请稍后重试",
                    details={"edge_b_host": host, "tier": tier.value, "active": active_count, "max": limit},
                )

            sid = f"sim_{uuid4().hex[:10]}"
            row = SimSession(
                session_id=sid,
                user_id=user.id,
                robot_model=robot_model,
                edge_b_host=host,
                tier=tier,
                policy_artifact_id=policy_artifact_id,
                scene_artifact_id=scene_artifact_id,
                dev_revision_id=dev_revision_id,
                status=SessionStatus.STARTING,
            )
            db.add(row)
            db.commit()
            db.refresh(row)
            station_logger.info(
                "pool=sim event=session_created session_id=%s user=%s tier=%s host=%s dev_rev=%s",
                sid,
                user.username,
                tier.value,
                host,
                dev_revision_id or "-",
            )
            return row

    def get_sim_session(self, session_id: str, user: Optional[AuthUser] = None) -> Optional[SimSession]:
        with SessionLocal() as db:
            row = db.get(SimSession, session_id)
            if row is None:
                return None
            if user is not None and row.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权访问他人的云仿真会话")
            return row

    def mark_sim_session_status(self, session_id: str, status: SessionStatus) -> bool:
        with SessionLocal() as db:
            row = db.get(SimSession, session_id)
            if row is None:
                return False
            row.status = status
            if status in (SessionStatus.STOPPED, SessionStatus.ERROR):
                row.ended_at = utcnow()
            db.commit()
            return True

    def end_sim_session(self, session_id: str, user: Optional[AuthUser] = None) -> bool:
        with SessionLocal() as db:
            row = db.get(SimSession, session_id)
            if row is None:
                return False
            if user is not None and row.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权结束他人的云仿真会话")
            if row.status in (SessionStatus.STARTING, SessionStatus.LIVE):
                row.status = SessionStatus.STOPPED
                row.ended_at = utcnow()
                db.commit()
                station_logger.info("pool=sim event=session_stopped session_id=%s", session_id)
                return True
            return False

    def get_sim_pool_summary(self, edge_b_host: Optional[str] = None) -> dict:
        host = (edge_b_host or settings.edge_b_host).strip()
        with SessionLocal() as db:
            rows = db.execute(
                select(SimSession, User.username)
                .join(User, SimSession.user_id == User.id)
                .where(
                    SimSession.edge_b_host == host,
                    SimSession.status.in_((SessionStatus.STARTING, SessionStatus.LIVE)),
                )
                .order_by(SimSession.created_at.desc())
            ).all()

            light_active = sum(1 for s, _ in rows if s.tier == SimTier.LIGHT)
            heavy_active = sum(1 for s, _ in rows if s.tier == SimTier.HEAVY)
            return {
                "edge_b_host": host,
                "light_active": light_active,
                "light_max": settings.sim_max_light,
                "heavy_active": heavy_active,
                "heavy_max": settings.sim_max_heavy,
                "sessions": [
                    {
                        "session_id": s.session_id,
                        "user_id": s.user_id,
                        "username": uname,
                        "robot_model": s.robot_model,
                        "edge_b_host": s.edge_b_host,
                        "tier": s.tier.value,
                        "status": s.status.value,
                        "policy_artifact_id": s.policy_artifact_id,
                        "scene_artifact_id": s.scene_artifact_id,
                        "dev_revision_id": s.dev_revision_id,
                        "created_at": _ts(s.created_at) or 0.0,
                    }
                    for s, uname in rows
                ],
            }

    # ==================== Sim-First 持久准入校验 ====================

    def mark_sim_verified(self, user: AuthUser, robot_model: str = "g1_dex3") -> float:
        with SessionLocal() as db:
            row = db.execute(
                select(UserSimClearance).where(
                    UserSimClearance.user_id == user.id,
                    UserSimClearance.robot_model == robot_model,
                )
            ).scalar_one_or_none()
            now = utcnow()
            if row is None:
                row = UserSimClearance(user_id=user.id, robot_model=robot_model, verified_at=now)
                db.add(row)
            else:
                row.verified_at = now
            db.commit()
            station_logger.info(
                "event=sim_verified user=%s robot_model=%s",
                user.username,
                robot_model,
            )
            return now.timestamp()

    def get_sim_clearance(self, user_id: int, robot_model: str = "g1_dex3") -> tuple[bool, Optional[float]]:
        with SessionLocal() as db:
            row = db.execute(
                select(UserSimClearance).where(
                    UserSimClearance.user_id == user_id,
                    UserSimClearance.robot_model == robot_model,
                )
            ).scalar_one_or_none()
            if row is None:
                return False, None
            return True, _ts(row.verified_at)

    def _check_policy_or_sim_clearance(
        self,
        db: Session,
        user: AuthUser,
        robot_model: str,
        policy_artifact_id: Optional[int],
        dev_revision_id: Optional[str] = None,
        live_probe: Optional[dict] = None,
    ) -> None:
        if policy_artifact_id is not None and dev_revision_id is not None:
            raise ResourceError(
                400,
                "RUNTIME_CONFLICT",
                "policy_artifact_id 与 dev_revision_id 不可同时指定",
            )

        # ---- 分支 1：开发容器直连 (dev_live) 独立准入 + B 端实时运行指纹核验 ----
        if dev_revision_id is not None:
            rev = db.get(DevRuntimeRevision, dev_revision_id)
            if rev is None:
                raise ResourceError(404, "DEV_REVISION_NOT_FOUND", "指定的开发容器运行版本不存在")
            if rev.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权使用他人的开发容器运行版本")
            if rev.robot_model != robot_model:
                raise ResourceError(
                    400,
                    "ROBOT_MODEL_MISMATCH",
                    f"运行版本绑定机型 ({rev.robot_model}) 与工位机型 ({robot_model}) 不匹配",
                )
            container = db.get(DevContainer, rev.container_id)
            if container is None or container.status != DevContainerStatus.RUNNING:
                raise ResourceError(409, "DEV_NOT_RUNNING", "关联开发容器未处于 RUNNING 状态，无法接入真机")
            if not rev.check_passed:
                raise ResourceError(
                    403,
                    "DEV_CHECK_REQUIRED",
                    "第 1 道门禁未通过：该运行版本尚未提交通过 `telehub check` 容器自检报告",
                )
            if not rev.sim_verified:
                raise ResourceError(
                    403,
                    "DEV_SIM_VERIFY_REQUIRED",
                    "第 2 道门禁未通过：该运行版本尚未在云仿真中完成交互验收 (sim_verified)，请先执行 `telehub sim` 跑通并确认通过",
                )
            if not rev.service_instance_id:
                raise ResourceError(
                    409,
                    "DEV_INSTANCE_UNBOUND",
                    "该运行版本未绑定活跃策略服务实例，请先执行 `telehub sim` 启动策略服务并完成仿真验收",
                )
            # 真机申请租约时刻：必须实时核对 B 端回报的当前容器运行版本，杜绝“生成链接后改代码/换权重/重启服务”
            if live_probe is None or not live_probe.get("healthy"):
                detail = (live_probe or {}).get("detail") or "容器内策略推理服务未运行或健康检查失败"
                raise ResourceError(
                    409,
                    "DEV_SERVICE_UNHEALTHY",
                    f"无法核验容器内当前策略服务：{detail}（请确认 `telehub sim` / `telehub real` 进程仍在运行）",
                )
            mismatches: list[str] = []
            checks = [
                ("service_instance_id", rev.service_instance_id, live_probe.get("service_instance_id")),
                ("code_sha256", rev.code_sha256, live_probe.get("code_sha256")),
                ("model_version", rev.model_version, live_probe.get("model_version")),
                ("env_hash", rev.env_hash, live_probe.get("env_hash")),
                ("policy_mode", rev.policy_mode.value, live_probe.get("policy_mode")),
                ("scene_version", rev.scene_version, live_probe.get("scene_version")),
            ]
            for field_name, expected, actual in checks:
                if str(actual or "") != str(expected or ""):
                    mismatches.append(f"{field_name}(预期={expected}, 当前={actual})")
            if mismatches:
                raise ResourceError(
                    409,
                    "DEV_RUNTIME_MISMATCH",
                    "检测到当前容器运行版本与云仿真验收版本不一致，真机准入已拦截："
                    + "；".join(mismatches)
                    + "。请重新执行 `telehub check` 与 `telehub sim` 验收后再上真机。",
                    details={"mismatches": mismatches, "revision_id": rev.id},
                )
            return

        # ---- 分支 2：BYOC 压缩包 / 冻结快照 (PolicyArtifact) 原有双门禁 ----
        if policy_artifact_id is not None:
            art = db.get(PolicyArtifact, policy_artifact_id)
            if art is None:
                raise ResourceError(404, "POLICY_NOT_FOUND", "指定的策略包不存在")
            if art.robot_model != robot_model:
                raise ResourceError(
                    400,
                    "ROBOT_MODEL_MISMATCH",
                    f"策略绑定机型 ({art.robot_model}) 与工位机型 ({robot_model}) 不匹配",
                )
            # 两级严格门禁：第 1 道无头冒烟 (verified) + 第 2 道云仿真交互 (sim_verified)
            passport_filters = (
                PolicyArtifact.user_id == user.id,
                PolicyArtifact.robot_model == robot_model,
                PolicyArtifact.sha256 == art.sha256,
                PolicyArtifact.image_id == art.image_id,
                PolicyArtifact.policy_mode == art.policy_mode,
                PolicyArtifact.entrypoint == art.entrypoint,
            )
            smoke_ok = art.verified or (
                db.execute(
                    select(PolicyArtifact.id).where(*passport_filters, PolicyArtifact.verified.is_(True)).limit(1)
                ).scalar_one_or_none()
                is not None
            )
            if not smoke_ok:
                raise ResourceError(
                    403,
                    "SMOKE_VERIFY_REQUIRED",
                    "第 1 道门禁未通过：该策略版本尚未通过无头冒烟验签 (verified)，请先在资产与策略库执行冒烟验签",
                )

            sim_ok = art.sim_verified or (
                db.execute(
                    select(PolicyArtifact.id).where(*passport_filters, PolicyArtifact.sim_verified.is_(True)).limit(1)
                ).scalar_one_or_none()
                is not None
            )
            if not sim_ok:
                raise ResourceError(
                    403,
                    "SIM_FIRST_REQUIRED",
                    "第 2 道门禁未通过：该策略已过冒烟验签，但尚未在云端实验室完成云仿真交互验收 (sim_verified)，请先跑通云仿真再上真机",
                )
            return

        # Pure SONIC teleop: require persisted UserSimClearance
        clearance = db.execute(
            select(UserSimClearance).where(
                UserSimClearance.user_id == user.id,
                UserSimClearance.robot_model == robot_model,
            )
        ).scalar_one_or_none()
        if clearance is None:
            raise ResourceError(
                403,
                "SIM_FIRST_REQUIRED",
                "请先在云仿真中完成放绳并执行一次行走/挥手验收，通过 Sim-First 后再进入真机",
            )

    # ==================== Layer 2: 物理真机工位 1:1 排他互斥锁 ====================

    def list_stations(self) -> list[Station]:
        with SessionLocal() as db:
            self._expire_stale_leases(db)
            return list(db.execute(select(Station).order_by(Station.id)).scalars().all())

    def get_station(self, station_id: str) -> Station:
        with SessionLocal() as db:
            self._expire_stale_leases(db)
            st = db.get(Station, station_id)
            if st is None:
                raise ResourceError(404, "STATION_NOT_FOUND", f"工位 {station_id} 不存在")
            return st

    def get_active_station_lease(self, station_id: str) -> tuple[Optional[StationLease], Optional[str]]:
        with SessionLocal() as db:
            self._expire_stale_leases(db)
            row = db.execute(
                select(StationLease, User.username)
                .join(User, StationLease.user_id == User.id)
                .where(
                    StationLease.station_id == station_id,
                    StationLease.status == LeaseStatus.ACTIVE,
                )
            ).first()
            if row is None:
                return None, None
            return row[0], row[1]

    def has_active_real_lease(self, station_id: Optional[str] = None) -> bool:
        with SessionLocal() as db:
            self._expire_stale_leases(db)
            q = select(func.count(StationLease.id)).where(StationLease.status == LeaseStatus.ACTIVE)
            if station_id:
                q = q.where(StationLease.station_id == station_id)
            return db.execute(q).scalar_one() > 0

    def allocate_station(
        self,
        station_id: str,
        user: AuthUser,
        require_ready: bool = True,
        readiness: Optional[EdgeReadiness] = None,
    ) -> StationLease:
        with SessionLocal() as db:
            self._expire_stale_leases(db)
            st = db.get(Station, station_id)
            if st is None:
                raise ResourceError(404, "STATION_NOT_FOUND", f"工位 {station_id} 不存在")

            if st.ops_status in (StationOpsStatus.OFFLINE, StationOpsStatus.CHARGING, StationOpsStatus.PENDING_RESET):
                raise ResourceError(
                    503,
                    "STATION_NOT_READY",
                    f"工位当前处于运维状态 {st.ops_status.value}，暂不可占用",
                )

            existing = db.execute(
                select(StationLease, User.username)
                .join(User, StationLease.user_id == User.id)
                .where(
                    StationLease.station_id == station_id,
                    StationLease.status == LeaseStatus.ACTIVE,
                )
            ).first()

            if existing is not None:
                lease_row, holder_name = existing
                if lease_row.user_id == user.id:
                    lease_row.last_active_at = utcnow()
                    db.commit()
                    db.refresh(lease_row)
                    return lease_row
                raise ResourceError(
                    409,
                    "STATION_OCCUPIED",
                    f"物理工位 {station_id} 已被 {holder_name} 排他占用（不影响您启动云仿真）",
                    details={"holder": holder_name, "station_id": station_id},
                )

            if require_ready and readiness is not None and not readiness.ready:
                raise ResourceError(
                    503,
                    "STATION_NOT_READY",
                    readiness.error or "B 端仿真栈/控制服务未就绪，请先检查就绪",
                )

            lease = StationLease(
                station_id=station_id,
                user_id=user.id,
                session_id=f"real_{uuid4().hex[:10]}",
                status=LeaseStatus.ACTIVE,
                last_active_at=utcnow(),
            )
            st.ops_status = StationOpsStatus.IN_USE
            db.add(lease)
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                raise ResourceError(
                    409,
                    "STATION_OCCUPIED",
                    f"物理工位 {station_id} 已被其他用户抢占",
                )
            db.refresh(lease)
            station_logger.info(
                "pool=real station=%s event=allocated user=%s session_id=%s",
                station_id,
                user.username,
                lease.session_id,
            )
            return lease

    def acquire_real_lease(
        self,
        station_id: str,
        user: AuthUser,
        policy_artifact_id: Optional[int] = None,
        dev_revision_id: Optional[str] = None,
        live_probe: Optional[dict] = None,
    ) -> StationLease:
        with SessionLocal() as db:
            self._expire_stale_leases(db)
            st = db.get(Station, station_id)
            if st is None:
                raise ResourceError(404, "STATION_NOT_FOUND", f"工位 {station_id} 不存在")

            self._check_policy_or_sim_clearance(
                db,
                user,
                st.robot_model,
                policy_artifact_id,
                dev_revision_id=dev_revision_id,
                live_probe=live_probe,
            )

            existing = db.execute(
                select(StationLease, User.username)
                .join(User, StationLease.user_id == User.id)
                .where(
                    StationLease.station_id == station_id,
                    StationLease.status == LeaseStatus.ACTIVE,
                )
            ).first()

            if existing is not None:
                lease_row, holder_name = existing
                if lease_row.user_id != user.id:
                    raise ResourceError(
                        409,
                        "LEASE_CONFLICT",
                        f"真机工位 {station_id} 正被 {holder_name} 排他占用（您可同时使用云仿真）",
                        details={"holder": holder_name, "session_id": lease_row.session_id},
                    )
                # Same user re-entering real session (e.g. after estop reset or from /m/stations allocate)
                lease_row.session_id = f"real_{uuid4().hex[:10]}"
                lease_row.policy_artifact_id = policy_artifact_id
                lease_row.dev_revision_id = dev_revision_id
                lease_row.last_active_at = utcnow()
                st.ops_status = StationOpsStatus.IN_USE
                db.commit()
                db.refresh(lease_row)
                station_logger.info(
                    "pool=real station=%s event=lease_refreshed user=%s session_id=%s dev_rev=%s",
                    station_id,
                    user.username,
                    lease_row.session_id,
                    dev_revision_id or "-",
                )
                return lease_row

            if st.ops_status in (StationOpsStatus.OFFLINE, StationOpsStatus.CHARGING, StationOpsStatus.PENDING_RESET):
                raise ResourceError(
                    503,
                    "STATION_NOT_READY",
                    f"工位当前处于运维状态 {st.ops_status.value}，无法启动真机测试",
                )

            lease = StationLease(
                station_id=station_id,
                user_id=user.id,
                session_id=f"real_{uuid4().hex[:10]}",
                policy_artifact_id=policy_artifact_id,
                dev_revision_id=dev_revision_id,
                status=LeaseStatus.ACTIVE,
                last_active_at=utcnow(),
            )
            st.ops_status = StationOpsStatus.IN_USE
            db.add(lease)
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                raise ResourceError(409, "LEASE_CONFLICT", f"真机工位 {station_id} 已被他人占用")
            db.refresh(lease)
            station_logger.info(
                "pool=real station=%s event=lease_acquired user=%s session_id=%s dev_rev=%s",
                station_id,
                user.username,
                lease.session_id,
                dev_revision_id or "-",
            )
            return lease

    def release_station(
        self,
        station_id: str,
        user: AuthUser,
        reason: str = "user_release",
    ) -> bool:
        with SessionLocal() as db:
            self._expire_stale_leases(db)
            lease = db.execute(
                select(StationLease).where(
                    StationLease.station_id == station_id,
                    StationLease.status == LeaseStatus.ACTIVE,
                )
            ).scalar_one_or_none()
            if lease is None:
                return False
            if lease.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "仅工位占用者或管理员可释放该工位")
            lease.status = LeaseStatus.RELEASED
            lease.released_at = utcnow()
            lease.release_reason = reason
            st = db.get(Station, station_id)
            if st and st.ops_status == StationOpsStatus.IN_USE:
                st.ops_status = (
                    StationOpsStatus.PENDING_RESET
                    if settings.real_require_ops_reset
                    else StationOpsStatus.READY
                )
            db.commit()
            station_logger.info(
                "pool=real station=%s event=released by=%s reason=%s",
                station_id,
                user.username,
                reason,
            )
            return True

    def release_by_session_id(self, session_id: str, user: Optional[AuthUser] = None) -> bool:
        # Try SimSession first
        if self.end_sim_session(session_id, user=user):
            return True
        # Otherwise check StationLease
        with SessionLocal() as db:
            lease = db.execute(
                select(StationLease).where(
                    StationLease.session_id == session_id,
                    StationLease.status == LeaseStatus.ACTIVE,
                )
            ).scalar_one_or_none()
            if lease is None:
                return False
            if user is not None and lease.user_id != user.id and user.role != UserRole.ADMIN:
                raise ResourceError(403, "FORBIDDEN", "无权释放他人的真机租约")
            lease.status = LeaseStatus.RELEASED
            lease.released_at = utcnow()
            lease.release_reason = "session_ended"
            st = db.get(Station, lease.station_id)
            if st and st.ops_status == StationOpsStatus.IN_USE:
                st.ops_status = (
                    StationOpsStatus.PENDING_RESET
                    if settings.real_require_ops_reset
                    else StationOpsStatus.READY
                )
            db.commit()
            station_logger.info(
                "pool=real station=%s event=lease_released session_id=%s",
                lease.station_id,
                session_id,
            )
            return True

    def update_station_ops_status(
        self,
        station_id: str,
        ops_status: StationOpsStatus,
        admin: AuthUser,
    ) -> Station:
        with SessionLocal() as db:
            st = db.get(Station, station_id)
            if st is None:
                raise ResourceError(404, "STATION_NOT_FOUND", f"工位 {station_id} 不存在")
            if ops_status == StationOpsStatus.READY:
                # If forcing READY, clear any stale active lease only if admin explicitly resets
                active = db.execute(
                    select(StationLease).where(
                        StationLease.station_id == station_id,
                        StationLease.status == LeaseStatus.ACTIVE,
                    )
                ).scalar_one_or_none()
                if active is not None:
                    active.status = LeaseStatus.RELEASED
                    active.released_at = utcnow()
                    active.release_reason = f"admin_ops_reset:{admin.username}"
            st.ops_status = ops_status
            db.commit()
            db.refresh(st)
            station_logger.info(
                "station=%s event=ops_status_updated status=%s by=%s",
                station_id,
                ops_status.value,
                admin.username,
            )
            return st

    # ==================== WebSocket 统一会话解析 ====================

    def resolve_ws_session(
        self,
        session_id: str,
        user: Optional[AuthUser] = None,
    ) -> Optional[ActiveWsSession]:
        with SessionLocal() as db:
            self._expire_stale_leases(db)

            sim_row = db.execute(
                select(SimSession, User.username)
                .join(User, SimSession.user_id == User.id)
                .where(
                    SimSession.session_id == session_id,
                    SimSession.status.in_((SessionStatus.STARTING, SessionStatus.LIVE)),
                )
            ).first()
            if sim_row is not None:
                sim, uname = sim_row
                if user is not None and sim.user_id != user.id and user.role != UserRole.ADMIN:
                    return None
                return ActiveWsSession(
                    kind="sim",
                    session_id=sim.session_id,
                    user_id=sim.user_id,
                    username=uname,
                    edge_b_host=sim.edge_b_host,
                    edge_b_port=settings.edge_b_sim_port,
                    policy_artifact_id=sim.policy_artifact_id,
                    scene_artifact_id=sim.scene_artifact_id,
                    dev_revision_id=sim.dev_revision_id,
                )

            real_row = db.execute(
                select(StationLease, Station, User.username)
                .join(Station, StationLease.station_id == Station.id)
                .join(User, StationLease.user_id == User.id)
                .where(
                    StationLease.session_id == session_id,
                    StationLease.status == LeaseStatus.ACTIVE,
                )
            ).first()
            if real_row is not None:
                lease, st, uname = real_row
                if user is not None and lease.user_id != user.id and user.role != UserRole.ADMIN:
                    return None
                lease.last_active_at = utcnow()
                db.commit()
                return ActiveWsSession(
                    kind="real",
                    session_id=lease.session_id,
                    user_id=lease.user_id,
                    username=uname,
                    edge_b_host=st.edge_b_host,
                    edge_b_port=st.edge_b_port,
                    orin_host=st.orin_host,
                    station_id=st.id,
                    policy_artifact_id=lease.policy_artifact_id,
                    scene_artifact_id=None,
                    dev_revision_id=lease.dev_revision_id,
                )
            return None

    def build_runtime_payload(
        self,
        policy_artifact_id: Optional[int],
        scene_artifact_id: Optional[int],
        public_base_url: str,
        dev_revision_id: Optional[str] = None,
    ) -> Optional[dict]:
        # ---- 分支 1：开发容器直连 (dev_live) 显式运行时组装，不经过 PolicyArtifact/code_bundle ----
        if dev_revision_id is not None:
            with SessionLocal() as db:
                rev = db.get(DevRuntimeRevision, dev_revision_id)
                if rev is None:
                    return None
                return {
                    "kind": "dev_live",
                    "container_id": rev.container_id,
                    "revision_id": rev.id,
                    "robot_model": rev.robot_model,
                    "policy_mode": rev.policy_mode.value,
                    "entrypoint": rev.entrypoint,
                    "policy_endpoint": f"http://{rev.container_id}:{rev.service_port}",
                    "service_port": int(rev.service_port),
                    "slots": rev.slots or {},
                    "scene_version": rev.scene_version,
                    "expected_fingerprint": {
                        "container_id": rev.container_id,
                        "service_instance_id": rev.service_instance_id,
                        "code_sha256": rev.code_sha256,
                        "model_version": rev.model_version,
                        "env_hash": rev.env_hash,
                        "policy_mode": rev.policy_mode.value,
                        "scene_version": rev.scene_version,
                    },
                }

        # ---- 分支 2：BYOC 压缩包 / 冻结快照运行时组装 ----
        if policy_artifact_id is None and scene_artifact_id is None:
            return None
        base = public_base_url.rstrip("/")
        with SessionLocal() as db:
            pol = db.get(PolicyArtifact, policy_artifact_id) if policy_artifact_id is not None else None
            sc = db.get(SceneArtifact, scene_artifact_id) if scene_artifact_id is not None else None
            if pol is None and sc is None:
                return None
            runtime: dict = {
                "kind": "byoc",
                "robot_model": pol.robot_model if pol else (sc.robot_model if sc else "g1_dex3"),
                "image_id": (
                    (pol.frozen_image_id or pol.image_id)
                    if pol
                    else "mvp/b-edge:sonic-v1.2-slim-bundle-20261211"
                ),
                "policy_mode": pol.policy_mode.value if pol else "vla_with_sonic",
                "code_bundle": (
                    {
                        "url": pol.file_url if pol.file_url.startswith("http") else f"{base}{pol.file_url}",
                        "sha256": pol.sha256,
                        "entrypoint": pol.entrypoint,
                    }
                    if pol is not None
                    else None
                ),
                "scene_bundle": (
                    {
                        "url": sc.file_url if sc.file_url.startswith("http") else f"{base}{sc.file_url}",
                        "sha256": sc.sha256,
                    }
                    if sc is not None
                    else None
                ),
            }
            return runtime

    def touch_real_lease_by_session(self, session_id: str) -> None:
        with SessionLocal() as db:
            lease = db.execute(
                select(StationLease).where(
                    StationLease.session_id == session_id,
                    StationLease.status == LeaseStatus.ACTIVE,
                )
            ).scalar_one_or_none()
            if lease is not None:
                lease.last_active_at = utcnow()
                db.commit()


resource_manager = ResourceManager()
