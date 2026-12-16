from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import time
from typing import Any, Optional

SHANGHAI = timezone(timedelta(hours=8))

# 放在项目目录之外（与 station_logger.py 一致），避免 uvicorn --reload / next dev 热重载
TRACE_DIR = Path(os.environ.get("TELEHUB_LOG_DIR", "/tmp/telehub_logs")) / "control_traces"


def _now_iso() -> str:
    return datetime.now(SHANGHAI).isoformat(timespec="milliseconds")


def _safe_filename(name: str) -> str:
    cleaned = "".join(ch if (ch.isalnum() or ch in "._-") else "_" for ch in name)
    return cleaned.strip("._") or "session"


def _teleop_sig(msg: dict[str, Any]) -> tuple:
    mv = msg.get("movement") or [0.0, 0.0, 0.0]
    fc = msg.get("facing") or [1.0, 0.0, 0.0]
    return (
        int(msg.get("mode", 0)),
        round(float(msg.get("speed", 0.0)), 3),
        round(float(msg.get("height", -1.0)), 3),
        round(float(mv[0]), 3) if len(mv) > 0 else 0.0,
        round(float(mv[1]), 3) if len(mv) > 1 else 0.0,
        round(float(fc[0]), 3) if len(fc) > 0 else 1.0,
        round(float(fc[1]), 3) if len(fc) > 1 else 0.0,
    )


class ControlTraceWriter:
    """
    A 端控制链路全量追踪日志（JSONL）：
    - 记录每条从 A 发往 B 的控制指令 (a_tx) 与 B 回传事件 (a_rx_event)
    - teleop 10 Hz 帧按「任何字段变化立即记录 + 相同帧每 1.0s 汇总一次」写盘，零丢信息且不撑爆磁盘
    - 带毫秒级 +08:00 时间戳与 epoch_ms，方便与 B 端 real_sessions / dev_live_flight 日志对齐
    """

    def __init__(
        self,
        session_id: str,
        *,
        kind: str,
        upstream_url: str,
        dev_revision_id: Optional[str] = None,
    ) -> None:
        self.session_id = session_id
        self._t0 = time.monotonic()
        self._fp = None
        self.path: Optional[Path] = None
        self._last_teleop_sig: Optional[tuple] = None
        self._last_teleop_mono = 0.0
        self._teleop_suppressed = 0

        try:
            TRACE_DIR.mkdir(parents=True, exist_ok=True)
            stamp = datetime.now(SHANGHAI).strftime("%Y%m%d_%H%M%S")
            fname = f"{stamp}_{_safe_filename(session_id)}.jsonl"
            self.path = TRACE_DIR / fname
            self._fp = self.path.open("a", encoding="utf-8", buffering=1)
            self.write(
                "session_open",
                kind=kind,
                upstream_url=upstream_url,
                dev_revision_id=dev_revision_id,
            )
        except OSError:
            self._fp = None

    def write(self, stage: str, **fields: Any) -> None:
        if self._fp is None:
            return
        now = time.time()
        rec: dict[str, Any] = {
            "ts": _now_iso(),
            "ts_ms": int(now * 1000),
            "mono_ms": round((time.monotonic() - self._t0) * 1000.0, 1),
            "side": "A",
            "stage": stage,
            "session_id": self.session_id,
            **fields,
        }
        try:
            self._fp.write(json.dumps(rec, ensure_ascii=False) + "\n")
        except OSError:
            pass

    def record_a_tx(self, msg: dict[str, Any]) -> None:
        msg_type = str(msg.get("type") or "")
        if msg_type in ("heartbeat", ""):
            return
        if msg_type == "teleop":
            sig = _teleop_sig(msg)
            now_m = time.monotonic()
            changed = sig != self._last_teleop_sig
            if not changed and (now_m - self._last_teleop_mono) < 1.0:
                self._teleop_suppressed += 1
                return
            suppressed = self._teleop_suppressed
            self._teleop_suppressed = 0
            self._last_teleop_sig = sig
            self._last_teleop_mono = now_m
            self.write(
                "a_tx",
                cmd_type="teleop",
                changed=changed,
                suppressed_since_last=suppressed,
                seq=msg.get("seq"),
                mode=sig[0],
                speed=sig[1],
                height=sig[2],
                movement=[sig[3], sig[4], 0.0],
                facing=[sig[5], sig[6], 0.0],
            )
            return

        # connect 里 runtime 可能含长 URL，保留关键摘要
        payload: dict[str, Any] = {k: v for k, v in msg.items() if k != "session_id"}
        self.write("a_tx", cmd_type=msg_type, payload=payload)

    def record_a_rx(self, msg: dict[str, Any]) -> None:
        msg_type = str(msg.get("type") or "")
        if msg_type in ("state", "heartbeat_ack", "log", ""):
            return
        if msg_type == "event":
            self.write(
                "a_rx_event",
                event=msg.get("event"),
                b_ts=msg.get("ts"),
                data=msg.get("data"),
            )
            return
        self.write("a_rx", msg_type=msg_type, payload=msg)

    def close(self, reason: str = "closed") -> None:
        if self._fp is None:
            return
        self.write("session_close", reason=reason, teleop_suppressed_tail=self._teleop_suppressed)
        try:
            self._fp.close()
        except OSError:
            pass
        self._fp = None


def list_a_traces(limit: int = 60) -> list[dict[str, Any]]:
    if not TRACE_DIR.is_dir():
        return []
    files = sorted(
        TRACE_DIR.glob("*.jsonl"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )[: max(1, min(limit, 200))]
    items: list[dict[str, Any]] = []
    for p in files:
        try:
            st = p.stat()
            items.append(
                {
                    "source": "a_trace",
                    "filename": p.name,
                    "size_bytes": st.st_size,
                    "mtime": datetime.fromtimestamp(st.st_mtime, SHANGHAI).isoformat(timespec="seconds"),
                    "mtime_epoch": st.st_mtime,
                }
            )
        except OSError:
            continue
    return items


def resolve_a_trace_path(filename: str) -> Optional[Path]:
    if not filename or "/" in filename or "\\" in filename or ".." in filename or not filename.endswith(".jsonl"):
        return None
    p = (TRACE_DIR / filename).resolve()
    try:
        p.relative_to(TRACE_DIR.resolve())
    except ValueError:
        return None
    return p if p.is_file() else None


def read_a_trace(
    filename: str,
    *,
    limit: int = 1000,
    stage: Optional[str] = None,
    q: Optional[str] = None,
) -> Optional[dict[str, Any]]:
    p = resolve_a_trace_path(filename)
    if p is None:
        return None
    raw_lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
    total_lines = len(raw_lines)
    q_low = (q or "").strip().lower()
    stage_filter = (stage or "").strip()

    entries: list[dict[str, Any]] = []
    for idx, ln in enumerate(raw_lines, 1):
        if not ln.strip():
            continue
        if q_low and q_low not in ln.lower():
            continue
        try:
            obj = json.loads(ln)
            if not isinstance(obj, dict):
                obj = {"raw": ln}
        except Exception:
            obj = {"raw": ln}
        if stage_filter:
            ev = str(obj.get("stage") or obj.get("event") or "")
            if ev != stage_filter:
                continue
        obj["_line"] = idx
        entries.append(obj)

    max_n = max(1, min(limit, 5000))
    truncated = len(entries) > max_n
    if truncated:
        entries = entries[-max_n:]
    return {
        "source": "a_trace",
        "filename": p.name,
        "total_lines": total_lines,
        "matched": len(entries),
        "truncated": truncated,
        "entries": entries,
    }
