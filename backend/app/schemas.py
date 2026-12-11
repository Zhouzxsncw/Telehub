from typing import Literal, Optional
from pydantic import BaseModel

EdgeBackend = Literal["sim", "real"]
SimTierLiteral = Literal["light", "heavy"]
StationOpsLiteral = Literal["READY", "IN_USE", "PENDING_RESET", "CHARGING", "OFFLINE"]


class LoginRequest(BaseModel):
    username: str
    password: str


class UserInfo(BaseModel):
    id: int
    username: str
    role: str


class LoginResponse(BaseModel):
    token: str
    user: UserInfo


class LeaseRequest(BaseModel):
    backend: EdgeBackend = "sim"
    client_id: Optional[str] = None
    station_id: Optional[str] = None
    robot_model: str = "g1_dex3"
    tier: SimTierLiteral = "light"
    policy_artifact_id: Optional[int] = None
    scene_artifact_id: Optional[int] = None
    dev_revision_id: Optional[str] = None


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
    pool: Literal["sim", "real"] = "sim"
    tier: Optional[SimTierLiteral] = None


class SimSessionInfo(BaseModel):
    session_id: str
    user_id: int
    username: str
    robot_model: str
    edge_b_host: str
    tier: SimTierLiteral
    status: str
    policy_artifact_id: Optional[int] = None
    scene_artifact_id: Optional[int] = None
    dev_revision_id: Optional[str] = None
    created_at: float


class SimPoolSummary(BaseModel):
    edge_b_host: str
    light_active: int
    light_max: int
    heavy_active: int
    heavy_max: int
    sessions: list[SimSessionInfo]


class LeaseStatusResponse(BaseModel):
    active_lease: Optional[LeaseInfo] = None
    panoramic_whep_url: Optional[str] = None
    sim_pool: Optional[SimPoolSummary] = None


class SimSessionCreateRequest(BaseModel):
    robot_model: str = "g1_dex3"
    tier: SimTierLiteral = "light"
    policy_artifact_id: Optional[int] = None
    scene_artifact_id: Optional[int] = None
    dev_revision_id: Optional[str] = None
    edge_b_host: Optional[str] = None


class StationOpsUpdateRequest(BaseModel):
    ops_status: StationOpsLiteral
