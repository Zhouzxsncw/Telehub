"use client";

import { useEffect, useRef, useState } from "react";
import { ExpandIcon } from "@/components/shell/icons";
import { MjcfRenderer } from "@/lib/render/MjcfRenderer";
import type { SimAssetFiles, SimStats } from "@/lib/sim/engine";
import type { WorkerFrame, WorkerInMsg, WorkerOutMsg } from "@/lib/sim/workerProtocol";

type Status = "loading" | "ready" | "error";

export default function SimStage({
  asset,
  mjbUrl,
  name,
  single = true,
  staticPreview = true,
  onStats,
  onSnapshot,
}: {
  asset?: SimAssetFiles;
  mjbUrl?: string;
  name: string;
  single?: boolean;
  staticPreview?: boolean;
  onStats?: (stats: SimStats) => void;
  onSnapshot?: (dataUrl: string) => void;
}) {
  const canvasA = useRef<HTMLCanvasElement>(null);
  const wrapA = useRef<HTMLDivElement>(null);
  const onStatsRef = useRef(onStats);
  onStatsRef.current = onStats;
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;

  const [status, setStatus] = useState<Status>("loading");
  const [progressText, setProgressText] = useState("加载 MuJoCo WASM…");
  const [error, setError] = useState("");
  const [stats, setStats] = useState<SimStats | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!asset && !mjbUrl) return;
    let cancelled = false;
    let raf = 0;
    let renderer: MjcfRenderer | null = null;
    let observer: ResizeObserver | null = null;
    let latestFrame: WorkerFrame | null = null;

    setStatus("loading");
    setError("");
    setProgressText("加载 MuJoCo WASM…");

    const worker = new Worker(new URL("../../lib/sim/mujoco.worker.ts", import.meta.url), {
      type: "module",
    });

    worker.onerror = (ev) => {
      if (!cancelled) {
        setError(ev.message || "MuJoCo Worker 启动失败");
        setStatus("error");
      }
    };

    worker.onmessage = (ev: MessageEvent<WorkerOutMsg>) => {
      if (cancelled) return;
      const msg = ev.data;

      if (msg.type === "progress") {
        if (msg.phase === "downloading") {
          if (msg.total && msg.total > 0 && msg.loaded !== undefined) {
            const pct = Math.min(100, Math.round((msg.loaded / msg.total) * 100));
            setProgressText(`正在下载仿真资产… ${pct}%`);
          } else {
            setProgressText("正在下载仿真资产…");
          }
        } else if (msg.phase === "compiling") {
          setProgressText("正在加载物理模型…");
        }
        return;
      }

      if (msg.type === "error") {
        setError(msg.message);
        setStatus("error");
        return;
      }

      if (msg.type === "ready") {
        setStats(msg.stats);
        onStatsRef.current?.(msg.stats);

        renderer = new MjcfRenderer(msg.sceneDesc);
        renderer.applyFrame(msg.initFrame);
        if (canvasA.current) renderer.attach(canvasA.current, "scene");

        observer = new ResizeObserver(() => renderer?.resize());
        if (wrapA.current) observer.observe(wrapA.current);

        const frameLoop = () => {
          if (cancelled || !renderer) return;
          if (latestFrame) {
            renderer.applyFrame(latestFrame);
            latestFrame = null;
          }
          renderer.render();
          if (!staticPreview) {
            raf = requestAnimationFrame(frameLoop);
          }
        };

        setStatus("ready");
        if (staticPreview) {
          renderer.render();
          // Re-render once on next frame in case ResizeObserver adjusted canvas size
          raf = requestAnimationFrame(() => {
            if (!cancelled && renderer) {
              renderer.render();
              if (onSnapshotRef.current && canvasA.current) {
                try {
                  onSnapshotRef.current(canvasA.current.toDataURL("image/png"));
                } catch {
                  /* ignore */
                }
              }
            }
          });
        } else {
          raf = requestAnimationFrame(frameLoop);
        }
        return;
      }

      if (msg.type === "frame") {
        latestFrame = msg.frame;
      }
    };

    worker.postMessage({
      type: "init",
      mjbUrl,
      asset,
      staticPreview,
    } satisfies WorkerInMsg);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      observer?.disconnect();
      try {
        worker.postMessage({ type: "dispose" } satisfies WorkerInMsg);
      } catch {
        /* ignore */
      }
      worker.terminate();
      renderer?.dispose();
    };
  }, [asset, mjbUrl, name, single, staticPreview, reloadKey]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) wrapA.current?.requestFullscreen?.();
    else document.exitFullscreen?.();
  };

  const badge = stats ? `${stats.nq} qpos` : "—";

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        <span>资产预览 · scene_cam</span>
        <span className="sp">
          <span style={{ fontSize: 9.5, color: "#a9b4ad" }}>mujoco_wasm</span>
          <button className="icon-btn" title="全屏" onClick={toggleFullscreen}>
            <ExpandIcon />
          </button>
        </span>
      </div>
      <div className="viewport" ref={wrapA}>
        <canvas ref={canvasA} className="sim-canvas" />
        <div className="cam-label">
          <span className="dot" />
          scene_cam
        </div>
        <div className="cam-badges">
          <span>WASM</span>
          <span>{badge}</span>
        </div>
        <div className="cam-hint">{name}</div>
        <div className="cam-status">
          {status === "ready" ? `MuJoCo · ${stats?.nu ?? 0} ctrl` : "初始化"}
        </div>
        {status !== "ready" && (
          <div className="sim-cover">
            <span>{status === "loading" ? progressText : error}</span>
            {status === "error" && (
              <button className="btn" onClick={() => setReloadKey((k) => k + 1)}>
                重新加载
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
