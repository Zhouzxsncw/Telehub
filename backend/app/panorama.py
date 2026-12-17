"""One on-demand L515 color capture shared by the station and teleop viewers."""
import asyncio
import struct
import time
from pathlib import Path

from .config import settings


async def color_device() -> str:
    if settings.l515_color_device:
        return settings.l515_color_device
    for entry in sorted(Path("/sys/class/video4linux").glob("video*")):
        usb = (entry / "device").resolve().parent
        try:
            if (usb / "idVendor").read_text().strip() != "8086" or (
                usb / "idProduct"
            ).read_text().strip() != "0b64":
                continue
        except FileNotFoundError:
            continue
        node = Path("/dev") / entry.name
        probe = await asyncio.create_subprocess_exec(
            "v4l2-ctl", "-d", str(node), "--list-formats",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        formats, _ = await probe.communicate()
        if b"'YUYV'" in formats or b"'MJPG'" in formats:
            return str(node)
    raise RuntimeError("L515 RGB device unavailable")


async def _pick_video_size(device: str) -> str:
    """Prefer 1280x720 when exposed by L515, else fall back cleanly."""
    try:
        probe = await asyncio.create_subprocess_exec(
            "v4l2-ctl", "-d", device, "--list-formats-ext",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        out, _ = await asyncio.wait_for(probe.communicate(), 3)
        text = out.decode("utf-8", errors="ignore")
        for candidate in ("1280x720", "960x540", "640x480"):
            if f"Discrete {candidate}" in text:
                return candidate
    except Exception:
        pass
    return "640x480"


async def _apply_isp_tuning(device: str) -> None:
    """Best-effort sharpness/contrast boost for clearer remote third-person view."""
    try:
        proc = await asyncio.create_subprocess_exec(
            "v4l2-ctl", "-d", device,
            "--set-ctrl=sharpness=85,contrast=58,brightness=12",
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        )
        await asyncio.wait_for(proc.communicate(), 2)
    except Exception:
        pass


async def capture(viewers: set) -> None:
    proc = None
    try:
        device = await color_device()
        video_size = await _pick_video_size(device)
        await _apply_isp_tuning(device)
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-nostdin", "-loglevel", "error", "-f", "v4l2",
            "-input_format", "yuyv422", "-framerate", "15", "-video_size", video_size,
            "-i", device, "-an", "-vf", "fps=15",
            "-c:v", "mjpeg", "-threads", "1", "-q:v", "2", "-f", "mpjpeg", "pipe:1",
            stdout=asyncio.subprocess.PIPE,
        )
        while viewers:
            headers = await asyncio.wait_for(proc.stdout.readuntil(b"\r\n\r\n"), 10)
            size = int(next(line.split(b":", 1)[1] for line in headers.splitlines()
                            if line.lower().startswith(b"content-length:")))
            if not 0 < size <= 4 * 1024 * 1024:
                raise ValueError("Invalid L515 frame size")
            jpeg = await asyncio.wait_for(proc.stdout.readexactly(size), 5)
            frame = struct.pack(">d", time.time()) + jpeg
            for queue in viewers:
                if queue.full():
                    queue.get_nowait()
                queue.put_nowait(frame)
    finally:
        if proc and proc.returncode is None:
            proc.kill()
            await proc.communicate()


class Panorama:
    def __init__(self):
        self.viewers = set()
        self.task = None
        self.lock = asyncio.Lock()

    async def stream(self, ws):
        queue = asyncio.Queue(maxsize=1)
        async with self.lock:
            self.viewers.add(queue)
            if self.task is None or self.task.done():
                self.task = asyncio.create_task(capture(self.viewers))
            capture_task = self.task
        try:
            while True:
                frame = asyncio.create_task(queue.get())
                try:
                    await asyncio.wait((frame, capture_task), return_when=asyncio.FIRST_COMPLETED)
                    if capture_task.done():
                        capture_task.result()
                        return
                    await ws.send_bytes(frame.result())
                finally:
                    frame.cancel()
        finally:
            async with self.lock:
                self.viewers.discard(queue)
                if not self.viewers and self.task:
                    self.task.cancel()
                    await asyncio.gather(self.task, return_exceptions=True)
                    self.task = None


panorama = Panorama()
