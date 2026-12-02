from typing import Literal, Optional
from pydantic import BaseModel

EdgeBackend = Literal["sim", "real"]


class LeaseRequest(BaseModel):
    backend: EdgeBackend = "sim"
    client_id: str = "browser"
    station_id: Optional[str] = None


class LeaseInfo(BaseModel):
    session_id: str
    client_id: str
    backend: EdgeBackend
    station_id: Optional[str] = None
    created_at: float


class LeaseResponse(BaseModel):
    session_id: str
    ws_control_url: str
    ws_video_url: str
    panoramic_whep_url: Optional[str] = None


class LeaseStatusResponse(BaseModel):
    active_lease: Optional[LeaseInfo] = None
    panoramic_whep_url: Optional[str] = None
