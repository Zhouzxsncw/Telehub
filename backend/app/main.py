from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .config import settings
from .db import DATABASE_URL, init_db
from .routers import api, artifacts, auth, dev_containers, ws


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(title="TeleHub Platform Server A", version="2.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(artifacts.router)
app.include_router(dev_containers.router)
app.include_router(api.router)
app.include_router(ws.router)


@app.get("/health")
async def health() -> dict:
    return {
        "ok": True,
        "version": "2.0.0",
        "edge_b": f"{settings.edge_b_host}:{settings.edge_b_port}",
        "db_dialect": DATABASE_URL.split(":", 1)[0],
    }


if settings.serve_static_dir:
    static_path = Path(settings.serve_static_dir).resolve()
    if static_path.is_dir():
        app.mount("/", StaticFiles(directory=str(static_path), html=True), name="static")
