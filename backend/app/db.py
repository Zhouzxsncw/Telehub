"""
TeleHub v2.0 数据库引擎、会话工厂与启动初始化（SQLite WAL / PostgreSQL 兼容）
"""

from __future__ import annotations

from sqlalchemy import create_engine, event, inspect, select, text
from sqlalchemy.orm import Session, sessionmaker

from .config import settings
from .models import Base, Station, StationOpsStatus, User, UserRole

DATABASE_URL = settings.resolve_database_url()

_connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}

engine = create_engine(
    DATABASE_URL,
    connect_args=_connect_args,
    future=True,
    pool_pre_ping=True,
)

if DATABASE_URL.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def _set_sqlite_pragmas(dbapi_connection, _connection_record) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA busy_timeout=5000")
        cursor.close()


SessionLocal = sessionmaker(bind=engine, class_=Session, expire_on_commit=False)


def _migrate_v2_1_columns() -> None:
    """幂等为已存在的表补齐 v2.1 / v2.2 新增列（SQLite/PG 通用）。"""
    insp = inspect(engine)
    tables = set(insp.get_table_names())
    with engine.begin() as conn:
        if "policy_artifacts" in tables:
            existing = {c["name"] for c in insp.get_columns("policy_artifacts")}
            migrations = [
                ("sim_verified", "ALTER TABLE policy_artifacts ADD COLUMN sim_verified BOOLEAN NOT NULL DEFAULT 0"),
                ("sim_verified_at", "ALTER TABLE policy_artifacts ADD COLUMN sim_verified_at DATETIME"),
                ("source_type", "ALTER TABLE policy_artifacts ADD COLUMN source_type VARCHAR(32) NOT NULL DEFAULT 'upload'"),
                ("dev_container_id", "ALTER TABLE policy_artifacts ADD COLUMN dev_container_id VARCHAR(64)"),
                ("frozen_image_id", "ALTER TABLE policy_artifacts ADD COLUMN frozen_image_id VARCHAR(160)"),
            ]
            for col, ddl in migrations:
                if col not in existing:
                    conn.execute(text(ddl))

        if "dev_containers" in tables:
            existing = {c["name"] for c in insp.get_columns("dev_containers")}
            dev_migrations = [
                ("route_path", "ALTER TABLE dev_containers ADD COLUMN route_path VARCHAR(128)"),
                ("access_token", "ALTER TABLE dev_containers ADD COLUMN access_token VARCHAR(128)"),
                ("disk_used_mb", "ALTER TABLE dev_containers ADD COLUMN disk_used_mb INTEGER NOT NULL DEFAULT 0"),
                ("stopped_at", "ALTER TABLE dev_containers ADD COLUMN stopped_at DATETIME"),
            ]
            for col, ddl in dev_migrations:
                if col not in existing:
                    conn.execute(text(ddl))
            # Normalize legacy enum values from early v2.1
            conn.execute(text("UPDATE dev_containers SET status = 'DELETED' WHERE status = 'DESTROYED'"))
            conn.execute(text("UPDATE dev_containers SET status = 'CREATING' WHERE status = 'STARTING'"))

        if "sim_sessions" in tables:
            existing = {c["name"] for c in insp.get_columns("sim_sessions")}
            if "dev_revision_id" not in existing:
                conn.execute(text("ALTER TABLE sim_sessions ADD COLUMN dev_revision_id VARCHAR(64)"))

        if "station_leases" in tables:
            existing = {c["name"] for c in insp.get_columns("station_leases")}
            if "dev_revision_id" not in existing:
                conn.execute(text("ALTER TABLE station_leases ADD COLUMN dev_revision_id VARCHAR(64)"))


def init_db() -> None:
    """建表并幂等写入默认演示账号与初始物理工位。"""
    from .auth import hash_password

    Base.metadata.create_all(bind=engine)
    _migrate_v2_1_columns()

    with SessionLocal() as db:
        # 1. Seed default multi-user accounts if users table is empty
        existing_user = db.execute(select(User.id).limit(1)).scalar_one_or_none()
        if existing_user is None:
            default_users = [
                ("admin", "telehub", UserRole.ADMIN),
                ("dev1", "telehub", UserRole.DEVELOPER),
                ("op1", "telehub", UserRole.OPERATOR),
                ("viewer1", "telehub", UserRole.VIEWER),
            ]
            for username, pwd, role in default_users:
                db.add(User(username=username, password_hash=hash_password(pwd), role=role))
            db.commit()

        # 2. Seed / sync default physical station station-g1-01 from .env
        station = db.get(Station, "station-g1-01")
        if station is None:
            db.add(
                Station(
                    id="station-g1-01",
                    name="Unitree G1 + Dex3-1（工位 1）",
                    scene="工位 A · 室内行走场",
                    location="上海实验室",
                    robot_model="g1_dex3",
                    edge_b_host=settings.edge_b_host,
                    edge_b_port=settings.edge_b_port,
                    supervisor_port=settings.b_supervisor_port,
                    orin_host=settings.real_orin_host,
                    panorama_url=settings.mediamtx_panoramic_whep_url or None,
                    ops_status=StationOpsStatus.READY,
                )
            )
            db.commit()
        else:
            changed = False
            if station.edge_b_host != settings.edge_b_host:
                station.edge_b_host = settings.edge_b_host
                changed = True
            if station.edge_b_port != settings.edge_b_port:
                station.edge_b_port = settings.edge_b_port
                changed = True
            if station.supervisor_port != settings.b_supervisor_port:
                station.supervisor_port = settings.b_supervisor_port
                changed = True
            if station.orin_host != settings.real_orin_host:
                station.orin_host = settings.real_orin_host
                changed = True
            if changed:
                db.commit()
