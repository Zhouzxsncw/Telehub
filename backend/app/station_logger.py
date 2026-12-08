import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path

# 放在项目目录之外（默认 /tmp/telehub_logs/station.log），避免 next dev / uvicorn --reload 监听日志文件触发无限热重载
LOG_DIR = Path(os.environ.get("TELEHUB_LOG_DIR", "/tmp/telehub_logs"))
LOG_FILE = LOG_DIR / "station.log"


def _build_logger() -> logging.Logger:
    logger = logging.getLogger("telehub.station")
    if logger.handlers:
        return logger

    LOG_DIR.mkdir(parents=True, exist_ok=True)
    logger.setLevel(logging.INFO)
    logger.propagate = False

    fmt = logging.Formatter(
        fmt="%(asctime)s [%(levelname)s] %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )

    file_handler = RotatingFileHandler(
        LOG_FILE,
        maxBytes=5 * 1024 * 1024,
        backupCount=3,
        encoding="utf-8",
    )
    file_handler.setFormatter(fmt)
    logger.addHandler(file_handler)

    return logger


station_logger = _build_logger()
