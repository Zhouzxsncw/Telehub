"""
TeleHub v2.0 策略包/场景包云仿真冒烟验签状态机 (A → B `validate` 协议)
- 管理异步验证任务状态、实时容器日志缓冲与多前端 WebSocket 订阅广播
- 验证通过后，持久化标记 (user_id, robot_model, sha256) 通行证为 verified=True
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import json
import time
from typing import Any, Optional
from uuid import uuid4

from sqlalchemy import update
import websockets

from .config import settings
from .db import SessionLocal
from .models import PolicyArtifact, PolicyMode, SceneArtifact
from .station_logger import station_logger


@dataclass
class ValidationJob:
    job_id: str
    policy_id: int
    scene_id: Optional[int]
    user_id: int
    username: str
    robot_model: str
    sha256: str
    image_id: str
    policy_mode: str
    entrypoint: str
    code_url: str
    scene_url: Optional[str]
    scene_sha256: Optional[str]
    steps: int
    status: str = "queued"  # queued | downloading | validating | passed | failed
    created_at: float = field(default_factory=time.time)
    finished_at: Optional[float] = None
    report: Optional[dict[str, Any]] = None
    logs: list[dict[str, Any]] = field(default_factory=list)
    subscribers: set[asyncio.Queue] = field(default_factory=set, repr=False)

    def to_dict(self) -> dict[str, Any]:
        return {
            "job_id": self.job_id,
            "policy_id": self.policy_id,
            "scene_id": self.scene_id,
            "robot_model": self.robot_model,
            "image_id": self.image_id,
            "policy_mode": self.policy_mode,
            "entrypoint": self.entrypoint,
            "steps": self.steps,
            "status": self.status,
            "created_at": self.created_at,
            "finished_at": self.finished_at,
            "report": self.report,
            "logs": self.logs[-300:],
        }


class ValidationManager:
    def __init__(self) -> None:
        self._jobs: dict[str, ValidationJob] = {}

    def get_job(self, job_id: str) -> Optional[ValidationJob]:
        return self._jobs.get(job_id)

    def _emit(self, job: ValidationJob, packet: dict[str, Any]) -> None:
        if packet.get("type") == "log":
            job.logs.append(packet)
            if len(job.logs) > 500:
                job.logs = job.logs[-500:]
        dead: list[asyncio.Queue] = []
        for q in job.subscribers:
            try:
                q.put_nowait(packet)
            except asyncio.QueueFull:
                dead.append(q)
        for q in dead:
            job.subscribers.discard(q)

    def _log(self, job: ValidationJob, line: str, stream: str = "stdout") -> None:
        self._emit(
            job,
            {
                "type": "log",
                "job_id": job.job_id,
                "stream": stream,
                "ts": time.time(),
                "line": line,
            },
        )

    def _status(self, job: ValidationJob, status: str, report: Optional[dict[str, Any]] = None) -> None:
        job.status = status
        if report is not None:
            job.report = report
        if status in ("passed", "failed"):
            job.finished_at = time.time()
        self._emit(
            job,
            {
                "type": "status",
                "job_id": job.job_id,
                "status": job.status,
                "report": job.report,
                "finished_at": job.finished_at,
            },
        )

    def subscribe(self, job_id: str) -> tuple[ValidationJob, asyncio.Queue]:
        job = self._jobs[job_id]
        q: asyncio.Queue = asyncio.Queue(maxsize=256)
        job.subscribers.add(q)
        return job, q

    def unsubscribe(self, job_id: str, q: asyncio.Queue) -> None:
        job = self._jobs.get(job_id)
        if job is not None:
            job.subscribers.discard(q)

    def start_job(
        self,
        *,
        policy: PolicyArtifact,
        scene: Optional[SceneArtifact],
        username: str,
        code_url: str,
        scene_url: Optional[str],
        steps: int = 50,
    ) -> ValidationJob:
        job_id = f"val_{time.strftime('%Y%m%d')}_{uuid4().hex[:8]}"
        job = ValidationJob(
            job_id=job_id,
            policy_id=policy.id,
            scene_id=scene.id if scene else None,
            user_id=policy.user_id,
            username=username,
            robot_model=policy.robot_model,
            sha256=policy.sha256,
            image_id=policy.frozen_image_id or policy.image_id,
            policy_mode=policy.policy_mode.value,
            entrypoint=policy.entrypoint,
            code_url=code_url,
            scene_url=scene_url,
            scene_sha256=scene.sha256 if scene else None,
            steps=max(5, min(500, steps)),
        )
        self._jobs[job_id] = job
        # Keep recent 100 jobs in memory
        if len(self._jobs) > 100:
            oldest = sorted(self._jobs.values(), key=lambda j: j.created_at)[: len(self._jobs) - 100]
            for old in oldest:
                if old.status in ("passed", "failed"):
                    self._jobs.pop(old.job_id, None)

        asyncio.create_task(self._run_job(job))
        return job

    def _persist_validation_result(self, job: ValidationJob, passed: bool, report: dict[str, Any]) -> None:
        with SessionLocal() as db:
            if passed:
                # 完整指纹通行证：同时兼容上传基础镜像与容器冻结镜像
                db.execute(
                    update(PolicyArtifact)
                    .where(
                        PolicyArtifact.user_id == job.user_id,
                        PolicyArtifact.robot_model == job.robot_model,
                        PolicyArtifact.sha256 == job.sha256,
                        (PolicyArtifact.frozen_image_id == job.image_id)
                        | (
                            PolicyArtifact.frozen_image_id.is_(None)
                            & (PolicyArtifact.image_id == job.image_id)
                        ),
                        PolicyArtifact.policy_mode == PolicyMode(job.policy_mode),
                        PolicyArtifact.entrypoint == job.entrypoint,
                    )
                    .values(verified=True, validation_report=report)
                )
                if job.scene_id is not None:
                    db.execute(
                        update(SceneArtifact)
                        .where(SceneArtifact.id == job.scene_id)
                        .values(verified=True)
                    )
            else:
                db.execute(
                    update(PolicyArtifact)
                    .where(PolicyArtifact.id == job.policy_id)
                    .values(validation_report=report)
                )
            db.commit()

    async def _run_job(self, job: ValidationJob) -> None:
        upstream_url = settings.edge_b_control_url
        self._log(
            job,
            f"[Platform-A] 启动冒烟验签任务 {job.job_id} | 机型={job.robot_model} | 镜像={job.image_id} | 入口={job.entrypoint}",
        )
        self._log(job, f"[Platform-A] 连接边缘验证节点 {upstream_url} …")

        payload: dict[str, Any] = {
            "type": "validate",
            "job_id": job.job_id,
            "robot_model": job.robot_model,
            "image_id": job.image_id,
            "policy_mode": job.policy_mode,
            "code_bundle": {
                "url": job.code_url,
                "sha256": job.sha256,
                "entrypoint": job.entrypoint,
            },
            "scene_bundle": (
                {"url": job.scene_url, "sha256": job.scene_sha256}
                if job.scene_url and job.scene_sha256
                else None
            ),
            "steps": job.steps,
        }

        try:
            async with websockets.connect(upstream_url, open_timeout=6.0, max_size=512 * 1024, proxy=None) as ws:
                await ws.send(json.dumps(payload))
                self._status(job, "downloading")
                self._log(job, "[Platform-A] 已向 B 端下发 validate 指令，等待容器无外网沙盒回传日志…")

                deadline = time.monotonic() + 180.0
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise asyncio.TimeoutError("冒烟验签超过 180 秒未收到 validation_report")
                    raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
                    if isinstance(raw, bytes):
                        continue
                    try:
                        msg = json.loads(raw)
                    except json.JSONDecodeError:
                        continue

                    mtype = msg.get("type")
                    if mtype == "log":
                        self._emit(
                            job,
                            {
                                "type": "log",
                                "job_id": job.job_id,
                                "stream": msg.get("stream", "stdout"),
                                "ts": msg.get("ts") or time.time(),
                                "line": str(msg.get("line", "")),
                            },
                        )
                    elif mtype == "event":
                        ev = msg.get("event")
                        data = msg.get("data") if isinstance(msg.get("data"), dict) else {}
                        if ev == "asset_downloading":
                            self._status(job, "downloading")
                            self._log(job, f"[Edge-B] 正在拉取并校验资产包 SHA256… {data.get('detail', '')}".strip())
                        elif ev == "validating":
                            self._status(job, "validating")
                            self._log(job, f"[Edge-B] 沙盒容器已启动 (--network=none)，执行 {job.steps} 步冒烟测试…")
                        elif ev == "validation_report":
                            passed = bool(data.get("passed"))
                            report = {
                                "job_id": job.job_id,
                                "passed": passed,
                                "steps_completed": data.get("steps_completed", job.steps if passed else 0),
                                "avg_step_ms": data.get("avg_step_ms"),
                                "p95_step_ms": data.get("p95_step_ms"),
                                "error_stage": data.get("error_stage"),
                                "detail": data.get("detail") or ("验证通过" if passed else "验证未通过"),
                                "verified_at": time.time(),
                            }
                            self._persist_validation_result(job, passed, report)
                            self._log(
                                job,
                                f"[Platform-A] 验签{'通过 (verified)' if passed else '失败'}：{report['detail']}",
                                stream="stdout" if passed else "stderr",
                            )
                            self._status(job, "passed" if passed else "failed", report=report)
                            station_logger.info(
                                "event=validation_done job_id=%s policy_id=%d user=%s passed=%s",
                                job.job_id,
                                job.policy_id,
                                job.username,
                                passed,
                            )
                            return
                    elif mtype == "error":
                        detail = str(msg.get("message") or msg.get("detail") or "B 端返回未知错误")
                        raise RuntimeError(detail)

                # Loop exited unexpectedly
        except Exception as exc:
            report = {
                "job_id": job.job_id,
                "passed": False,
                "steps_completed": 0,
                "error_stage": "connection_or_runtime",
                "detail": f"无法完成冒烟验签：{exc}",
                "verified_at": time.time(),
            }
            self._persist_validation_result(job, False, report)
            self._log(job, f"[ERROR] {report['detail']}", stream="stderr")
            self._status(job, "failed", report=report)
            station_logger.warning(
                "event=validation_failed job_id=%s policy_id=%d err=%s",
                job.job_id,
                job.policy_id,
                exc,
            )


validation_manager = ValidationManager()
