import asyncio
import time
import uuid
from typing import Optional

from .schemas import EdgeBackend, LeaseInfo


class LeaseManager:
    """单机租约互斥锁管理器（mvp_python_react.md §5.2）。"""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._active: Optional[LeaseInfo] = None

    @property
    def active_lease(self) -> Optional[LeaseInfo]:
        return self._active

    async def acquire(
        self,
        backend: EdgeBackend = "sim",
        client_id: str = "browser",
        station_id: Optional[str] = None,
    ) -> Optional[LeaseInfo]:
        async with self._lock:
            if self._active is not None:
                return None
            lease = LeaseInfo(
                session_id=f"sess_{uuid.uuid4().hex[:8]}",
                client_id=client_id,
                backend=backend,
                station_id=station_id,
                created_at=time.time(),
            )
            self._active = lease
            return lease

    async def release(self, session_id: str) -> bool:
        async with self._lock:
            if self._active is not None and self._active.session_id == session_id:
                self._active = None
                return True
            return False

    def is_valid(self, session_id: str) -> bool:
        return self._active is not None and self._active.session_id == session_id


lease_manager = LeaseManager()
