import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .config import settings
from .db import DATABASE_URL, init_db
from .dev_container_manager import dev_container_manager
from .routers import api, artifacts, auth, dev_containers, ws


async def _dev_idle_sweep_loop() -> None:
    while True:
        await asyncio.sleep(60.0)
        try:
            await dev_container_manager.sweep_idle_and_zombie_containers()
        except asyncio.CancelledError:
            raise
        except Exception:
            pass


async def _dev_reconcile_loop() -> None:
    # Startup reconciliation (short delay so server startup stays non-blocking)
    await asyncio.sleep(2.0)
    while True:
        try:
            await dev_container_manager.reconcile_with_edge_b()
        except asyncio.CancelledError:
            raise
        except Exception:
            pass
        await asyncio.sleep(float(max(30, settings.dev_reconcile_interval_sec)))


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    sweep_task = asyncio.create_task(_dev_idle_sweep_loop())
    reconcile_task = asyncio.create_task(_dev_reconcile_loop())
    try:
        yield
    finally:
        for task in (sweep_task, reconcile_task):
            task.cancel()
        await asyncio.gather(sweep_task, reconcile_task, return_exceptions=True)


app = FastAPI(title="TeleHub Platform Server A", version="2.2.0", lifespan=lifespan)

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
        "version": "2.2.0",
        "edge_b": f"{settings.edge_b_host}:{settings.edge_b_port}",
        "edge_b_sim": f"{settings.edge_b_host}:{settings.edge_b_sim_port}",
        "edge_b_dev_gateway": f"{settings.edge_b_host}:{settings.edge_b_dev_gateway_port}",
        "db_dialect": DATABASE_URL.split(":", 1)[0],
    }


if settings.serve_static_dir:
    static_path = Path(settings.serve_static_dir).resolve()
    if static_path.is_dir():
        app.mount("/", StaticFiles(directory=str(static_path), html=True), name="static")
