"""
TeleHub v2.0 Platform A 数据库模型 (SQLAlchemy 2.0)
支持：
1. 统一用户鉴权 (users)
2. 多工位物理设备注册与运维复位状态机 (stations)
3. 策略包与场景包资产管理及 Sim-First 验签凭证 (policy_artifacts, scene_artifacts, user_sim_clearances)
4. 双层并发资源隔离：云仿真多并发池 (sim_sessions) vs 真机工位 1:1 排他互斥锁 (station_leases)
"""

from __future__ import annotations

import enum
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _value_enum(enum_cls: type[enum.Enum]) -> Enum:
    """始终以枚举小写/精确 .value 存库，避免与部分唯一索引 WHERE 条件大小写不一致；关闭 DB CHECK 约束方便后续平滑扩展枚举值。"""
    return Enum(
        enum_cls,
        values_callable=lambda obj: [e.value for e in obj],
        native_enum=False,
        create_constraint=False,
        validate_strings=True,
    )


class Base(DeclarativeBase):
    pass


# ==================== 枚举定义 ====================


class UserRole(str, enum.Enum):
    OPERATOR = "operator"    # 普通遥操员
    DEVELOPER = "developer"  # 算法开发者（可上传策略/场景）
    ADMIN = "admin"          # 现场运维/管理员
    VIEWER = "viewer"        # 只读旁观者


class StationOpsStatus(str, enum.Enum):
    READY = "READY"                  # 已复位、电量充足，可预约
    IN_USE = "IN_USE"                # 正在被真机租约占用
    PENDING_RESET = "PENDING_RESET"  # 任务结束，等待现场人工复位确认
    CHARGING = "CHARGING"            # 充电中
    OFFLINE = "OFFLINE"              # 离线/故障维护


class PolicyMode(str, enum.Enum):
    VLA_WITH_SONIC = "vla_with_sonic"            # 模式 A：高层 VLA (64+7+7) + 平台默认 SONIC WBC
    CUSTOM_WBC = "custom_wbc"                    # 模式 B：用户自定义全身 WBC 策略
    VLA_WITH_CUSTOM_WBC = "vla_with_custom_wbc"  # 模式 C：高层 VLA + 用户自定义 WBC 策略


class SimTier(str, enum.Enum):
    LIGHT = "light"  # 轻量档：纯遥操 / 数采 / ONNX (2~4GB 显存，支持多并发)
    HEAVY = "heavy"  # 重型档：VLA .pt / .safetensors (12~16GB 显存，单卡互斥)


class SessionStatus(str, enum.Enum):
    STARTING = "starting"
    LIVE = "live"
    STOPPED = "stopped"
    ERROR = "error"


class LeaseStatus(str, enum.Enum):
    ACTIVE = "active"
    RELEASED = "released"
    EXPIRED = "expired"


class DevContainerStatus(str, enum.Enum):
    CREATING = "CREATING"
    RUNNING = "RUNNING"
    STOPPED = "STOPPED"
    DELETING = "DELETING"
    DELETED = "DELETED"
    ERROR = "ERROR"


# ==================== 核心数据表 ====================


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(256), nullable=False)
    role: Mapped[UserRole] = mapped_column(_value_enum(UserRole), default=UserRole.DEVELOPER, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    policies: Mapped[list[PolicyArtifact]] = relationship(back_populates="owner")
    scenes: Mapped[list[SceneArtifact]] = relationship(back_populates="owner")


class Station(Base):
    """物理真机工位注册表（强绑定实体机器人与全景相机）"""

    __tablename__ = "stations"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)  # 例如 "station-g1-01"
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    scene: Mapped[str] = mapped_column(String(128), nullable=False, default="工位 A · 室内行走场")
    location: Mapped[str] = mapped_column(String(128), nullable=False, default="上海实验室")
    robot_model: Mapped[str] = mapped_column(String(64), nullable=False, default="g1_dex3")
    edge_b_host: Mapped[str] = mapped_column(String(64), nullable=False)
    edge_b_port: Mapped[int] = mapped_column(Integer, default=8765, nullable=False)
    supervisor_port: Mapped[int] = mapped_column(Integer, default=5561, nullable=False)
    orin_host: Mapped[str] = mapped_column(String(64), nullable=False)
    panorama_url: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)

    ops_status: Mapped[StationOpsStatus] = mapped_column(
        _value_enum(StationOpsStatus), default=StationOpsStatus.READY, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class PolicyArtifact(Base):
    """用户上传的策略包资产（.pt / .safetensors / .onnx 打包为 .zip）"""

    __tablename__ = "policy_artifacts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    version: Mapped[str] = mapped_column(String(32), default="v1", nullable=False)

    # 锁定机器人型号与平台预置基础镜像
    robot_model: Mapped[str] = mapped_column(String(64), nullable=False, default="g1_dex3")
    image_id: Mapped[str] = mapped_column(String(128), nullable=False)
    policy_mode: Mapped[PolicyMode] = mapped_column(
        _value_enum(PolicyMode), default=PolicyMode.VLA_WITH_SONIC, nullable=False
    )

    file_url: Mapped[str] = mapped_column(String(512), nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    entrypoint: Mapped[str] = mapped_column(String(128), nullable=False)  # 如 "main:MyVLAPolicy"

    # 两级 Sim-First 验签状态：先无头冒烟 (verified)，再云仿真交互 (sim_verified)
    verified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    sim_verified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    sim_verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    source_type: Mapped[str] = mapped_column(String(32), default="upload", nullable=False)  # upload | dev_freeze
    dev_container_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    frozen_image_id: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    validation_report: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    owner: Mapped[User] = relationship(back_populates="policies")

    __table_args__ = (
        Index("ix_policy_passport", "user_id", "robot_model", "sha256"),
    )


class SceneArtifact(Base):
    """用户上传的自定义仿真环境包（强制挂载平台内置机器人本体）"""

    __tablename__ = "scene_artifacts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    robot_model: Mapped[str] = mapped_column(String(64), nullable=False, default="g1_dex3")
    file_url: Mapped[str] = mapped_column(String(512), nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    verified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    owner: Mapped[User] = relationship(back_populates="scenes")


class UserSimClearance(Base):
    """用户基础遥操 Sim-First 准入记录（持久化，重启不丢失）"""

    __tablename__ = "user_sim_clearances"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True, nullable=False)
    robot_model: Mapped[str] = mapped_column(String(64), nullable=False, default="g1_dex3")
    verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    __table_args__ = (
        UniqueConstraint("user_id", "robot_model", name="uq_user_robot_sim_clearance"),
    )


class SimSession(Base):
    """云仿真并发算力池会话（不占用物理工位锁，允许多用户按显存配额并发）"""

    __tablename__ = "sim_sessions"

    session_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True, nullable=False)
    robot_model: Mapped[str] = mapped_column(String(64), nullable=False, default="g1_dex3")
    edge_b_host: Mapped[str] = mapped_column(String(64), nullable=False)
    tier: Mapped[SimTier] = mapped_column(_value_enum(SimTier), default=SimTier.LIGHT, nullable=False)

    policy_artifact_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("policy_artifacts.id"), nullable=True
    )
    scene_artifact_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("scene_artifacts.id"), nullable=True
    )
    dev_revision_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("dev_runtime_revisions.id"), nullable=True
    )

    status: Mapped[SessionStatus] = mapped_column(
        _value_enum(SessionStatus), default=SessionStatus.STARTING, index=True, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    ended_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class StationLease(Base):
    """真机工位 1:1 排他互斥租约表（仅绑定物理工位，不影响其他用户跑云仿真）"""

    __tablename__ = "station_leases"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    station_id: Mapped[str] = mapped_column(ForeignKey("stations.id"), index=True, nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True, nullable=False)
    session_id: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    policy_artifact_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("policy_artifacts.id"), nullable=True
    )
    dev_revision_id: Mapped[Optional[str]] = mapped_column(
        ForeignKey("dev_runtime_revisions.id"), nullable=True
    )

    status: Mapped[LeaseStatus] = mapped_column(
        _value_enum(LeaseStatus), default=LeaseStatus.ACTIVE, nullable=False
    )
    last_active_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    released_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    release_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    # 数据库级部分唯一索引：确保同一 station_id 同时最多只有 1 条 active 租约（SQLite 3.8+ / PostgreSQL 均支持）
    __table_args__ = (
        Index(
            "uq_active_station_lease",
            "station_id",
            unique=True,
            sqlite_where=text("status = 'active'"),
            postgresql_where=text("status = 'active'"),
        ),
    )


class DevContainer(Base):
    """云端开发容器（Dev Container · 可写开发态，禁止直连真机，须冻结为 PolicyArtifact 后流转）"""

    __tablename__ = "dev_containers"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)  # 例如 "dev_u1_a1b2c3"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False, default="默认开发容器")
    robot_model: Mapped[str] = mapped_column(String(64), nullable=False, default="g1_dex3")
    base_image_id: Mapped[str] = mapped_column(String(128), nullable=False)
    edge_b_host: Mapped[str] = mapped_column(String(64), nullable=False)
    # Scheme B 单网关内部路由（:8770 /dev-env/<id>/ + X-TeleHub-Dev-Token）；ide_port 保留作兼容回退
    route_path: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    access_token: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    ide_port: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    volume_path: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
    disk_used_mb: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    gpu_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    status: Mapped[DevContainerStatus] = mapped_column(
        _value_enum(DevContainerStatus), default=DevContainerStatus.CREATING, index=True, nullable=False
    )
    last_active_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    stopped_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class DevRuntimeRevision(Base):
    """
    开发容器直连运行版本（dev_live）独立准入与仿真验收记录：
    - 与 BYOC 压缩包 PolicyArtifact 彻底隔离，不混用 verified 语义
    - 绑定容器 + 运行实例 + 代码哈希 + 权重版本 + 依赖环境哈希 + 策略模式 + 仿真场景版本
    - 真机申请租约时，Platform A 实时向 B 端探测当前容器策略服务指纹并核对与 sim_verified 版本一致
    """

    __tablename__ = "dev_runtime_revisions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)  # e.g. "rev_a1b2c3d4"
    container_id: Mapped[str] = mapped_column(
        ForeignKey("dev_containers.id"), index=True, nullable=False
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True, nullable=False)
    robot_model: Mapped[str] = mapped_column(String(64), nullable=False, default="g1_dex3")
    policy_mode: Mapped[PolicyMode] = mapped_column(
        _value_enum(PolicyMode), default=PolicyMode.VLA_WITH_SONIC, nullable=False
    )
    entrypoint: Mapped[str] = mapped_column(String(128), nullable=False, default="main:ExampleMyVLAPolicy")
    service_port: Mapped[int] = mapped_column(Integer, default=6000, nullable=False)
    service_instance_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    # 完整版本指纹（覆盖代码、模型、依赖、场景）
    code_sha256: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    model_version: Mapped[str] = mapped_column(String(128), nullable=False, default="none")
    env_hash: Mapped[str] = mapped_column(String(64), nullable=False, default="unknown")
    scene_version: Mapped[str] = mapped_column(String(128), nullable=False, default="default")
    slots: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)

    # 第 1 道：容器内 telehub check 自检报告（显式区分于 BYOC verified）
    check_passed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    check_report: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)

    # 第 2 道：云仿真交互验收记录（绑定此具体 revision_id 与运行实例）
    sim_verified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    sim_verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    sim_session_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    __table_args__ = (
        Index("ix_dev_rev_container_created", "container_id", "created_at"),
    )
