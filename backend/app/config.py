from pathlib import Path
from typing import Optional
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(Path(__file__).resolve().parent.parent / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    edge_b_host: str = "127.0.0.1"
    edge_b_port: int = 8765
    edge_b_sim_port: int = 8768
    edge_b_dev_gateway_port: int = 8770
    b_supervisor_port: int = 5561
    b_supervisor_token: str = ""
    real_orin_host: str = "192.168.1.100"
    mediamtx_panoramic_whep_url: Optional[str] = None
    l515_color_device: str = ""
    serve_static_dir: Optional[str] = None

    # TeleHub v2.0 / v2.1: Persistence, Auth, Concurrency & Dev Container Quotas
    database_url: str = ""
    auth_secret: str = "telehub-dev-jwt-secret-change-in-prod"
    auth_token_ttl_sec: int = 8 * 3600
    sim_max_light: int = 3
    sim_max_heavy: int = 1
    station_idle_timeout_sec: int = 1800
    dev_idle_timeout_sec: int = 0            # MVP: 0=不自动休眠（生产可改为 1800）
    dev_stopped_ttl_sec: int = 7 * 86400     # 7 days STOPPED -> auto dev_destroy
    dev_reconcile_interval_sec: int = 300    # 5 min orphan reconciliation via dev_list
    dev_max_running_per_user: int = 2        # MVP 放宽：单用户同时运行上限
    dev_max_total_per_user: int = 4          # MVP 放宽：单用户总数上限
    dev_max_running_global: int = 4          # 单节点全局并发运行上限
    dev_disk_quota_mb: int = 204800          # MVP 放宽：单容器 200 GB 磁盘上限
    dev_disk_warn_mb: int = 184320           # 单容器 180 GB 磁盘黄牌告警线
    dev_allow_gpu: bool = True               # MVP 默认开放 GPU 透传（支持 3pkg 双 VLA 常驻显存）
    dev_policy_port: int = 6000              # 开发容器内统一策略推理服务端口
    web_base_url: str = "http://localhost:3000"  # telehub CLI 输出可点击网页链接的前端地址
    api_public_url: str = ""                 # 可选：注入开发容器的 TELEHUB_API_URL（留空则自动推导）
    real_require_ops_reset: bool = False
    upload_dir: str = ""

    @property
    def edge_b_control_url(self) -> str:
        return f"ws://{self.edge_b_host}:{self.edge_b_port}/control"

    @property
    def b_supervisor_base_url(self) -> str:
        return f"http://{self.edge_b_host}:{self.b_supervisor_port}"

    def edge_b_video_url(self, session_id: str, cam: str = "camera_4") -> str:
        return f"ws://{self.edge_b_host}:{self.edge_b_port}/video?session_id={session_id}&cam={cam}"

    def resolve_database_url(self) -> str:
        if self.database_url.strip():
            return self.database_url.strip()
        for candidate in (
            Path.home() / ".local" / "share" / "telehub" / "telehub.db",
            Path("/tmp") / "telehub_data" / "telehub.db",
        ):
            try:
                candidate.parent.mkdir(parents=True, exist_ok=True)
                probe = candidate.parent / ".write_probe"
                probe.write_text("ok", encoding="utf-8")
                probe.unlink(missing_ok=True)
                return f"sqlite:///{candidate}"
            except OSError:
                continue
        return "sqlite:////tmp/telehub.db"

    def resolve_upload_dir(self) -> Path:
        if self.upload_dir.strip():
            p = Path(self.upload_dir.strip()).expanduser()
            p.mkdir(parents=True, exist_ok=True)
            return p
        for candidate in (
            Path.home() / ".local" / "share" / "telehub" / "uploads",
            Path("/tmp") / "telehub_data" / "uploads",
        ):
            try:
                candidate.mkdir(parents=True, exist_ok=True)
                return candidate
            except OSError:
                continue
        fallback = Path("/tmp/telehub_uploads")
        fallback.mkdir(parents=True, exist_ok=True)
        return fallback


settings = Settings()
