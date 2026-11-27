"use client";

import { useEffect, useRef, useState } from "react";
import { ExpandIcon } from "@/components/shell/icons";
import { MjcfRenderer } from "@/lib/render/MjcfRenderer";
import { SimEngine, type SimAssetFiles, type SimStats } from "@/lib/sim/engine";

type Status = "loading" | "ready" | "error";

export default function SimStage({
  asset,
  name,
  single = true,
  staticPreview = true,
  onStats,
}: {
  asset: SimAssetFiles;
  name: string;
  single?: boolean;
  staticPreview?: boolean;
  onStats?: (stats: SimStats) => void;
}) {
  const canvasA = useRef<HTMLCanvasElement>(null);
  const wrapA = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState("");
  const [stats, setStats] = useState<SimStats | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    let engine: SimEngine | null = null;
    let renderer: MjcfRenderer | null = null;
    let observer: ResizeObserver | null = null;

    const boot = async () => {
      try {
        setStatus("loading");
        const e = await SimEngine.create(asset);
        if (cancelled) {
          e.dispose();
          return;
        }
        engine = e;
        setStats(e.stats);
        onStats?.(e.stats);

        renderer = new MjcfRenderer(e);
        if (canvasA.current) renderer.attach(canvasA.current, "scene");

        observer = new ResizeObserver(() => renderer?.resize());
        if (wrapA.current) observer.observe(wrapA.current);

        let lastTime = performance.now();
        const frame = (now: number) => {
          if (cancelled || !engine || !renderer) return;
          const dt = Math.min((now - lastTime) / 1000, 0.05);
          lastTime = now;
          if (!staticPreview) engine.step(dt);
          renderer.syncFromEngine();
          renderer.render();
          raf = requestAnimationFrame(frame);
        };

        setStatus("ready");
        raf = requestAnimationFrame(frame);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setStatus("error");
        }
      }
    };

    void boot();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      observer?.disconnect();
      renderer?.dispose();
      engine?.dispose();
    };
  }, [asset, name, single, staticPreview, onStats, reloadKey]);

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
            <span>{status === "loading" ? "加载 MuJoCo WASM…" : error}</span>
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
