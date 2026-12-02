from typing import Optional
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    edge_b_host: str = "127.0.0.1"
    edge_b_port: int = 8765
    real_orin_host: str = "192.168.1.100"
    mediamtx_panoramic_whep_url: Optional[str] = None
    serve_static_dir: Optional[str] = None

    @property
    def edge_b_control_url(self) -> str:
        return f"ws://{self.edge_b_host}:{self.edge_b_port}/control"

    def edge_b_video_url(self, session_id: str, cam: str = "camera_4") -> str:
        return f"ws://{self.edge_b_host}:{self.edge_b_port}/video?session_id={session_id}&cam={cam}"


settings = Settings()
