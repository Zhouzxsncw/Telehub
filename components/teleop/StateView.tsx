"use client";

import { useEffect, useRef, useState } from "react";
import { MjcfRenderer } from "@/lib/render/MjcfRenderer";
import { composeSceneRobot } from "@/lib/sim/compose";
import { fileMapFromXml, SimEngine } from "@/lib/sim/engine";
import { G1_SCENE_ENTRY, G1_SCENE_XML, loadG1RobotFiles } from "@/lib/sim/g1";
import { teleop } from "@/lib/teleop/store";
import Hud from "./Hud";

export default function StateView() {
  const egoRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [swapped, setSwapped] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    let engine: SimEngine | null = null;
    let renderer: MjcfRenderer | null = null;
    let observer: ResizeObserver | null = null;

    const boot = async () => {
      try {
        setStatus("loading");
        const sceneFiles = fileMapFromXml(G1_SCENE_XML, G1_SCENE_ENTRY);
        const robotFiles = await loadG1RobotFiles();
        if (cancelled) return;
        const composed = composeSceneRobot(sceneFiles, robotFiles);
        const e = await SimEngine.create(composed);
        if (cancelled) {
          e.dispose();
          return;
        }
        engine = e;
        renderer = new MjcfRenderer(e);
        if (egoRef.current) renderer.attach(egoRef.current, "ego");
        if (sceneRef.current) renderer.attach(sceneRef.current, "scene");

        observer = new ResizeObserver(() => renderer?.resize());
        if (stageRef.current) observer.observe(stageRef.current);

        teleop.setMedia("ego", { status: "live", latencyMs: 0 });
        teleop.setMedia("panorama", { status: "live", latencyMs: 0 });

        const frame = () => {
          if (cancelled || !engine || !renderer) return;
          const qpos = teleop.get().state?.qpos;
          if (qpos && qpos.length > 0) {
            engine.setQpos(0, qpos);
            engine.forward();
          }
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
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) stageRef.current?.requestFullscreen?.();
    else document.exitFullscreen?.();
  };

  return (
    <div className="media-stage" ref={stageRef} onDoubleClick={toggleFullscreen}>
      <div className={`media-slot ${swapped ? "pip" : "main"}`} onClick={swapped ? () => setSwapped(false) : undefined}>
        <canvas ref={egoRef} className="sim-canvas" />
        <div className="cam-label">
          <span className="dot" />
          第一人称 · B headless MuJoCo (qpos)
        </div>
      </div>

      <div className={`media-slot ${swapped ? "main" : "pip"}`} onClick={!swapped ? () => setSwapped(true) : undefined}>
        <canvas ref={sceneRef} className="sim-canvas" />
        <div className="cam-label">
          <span className="dot" />
          第三视角 · three.js
        </div>
        {!swapped && <span className="pip-hint">点击互换</span>}
      </div>

      <Hud backendLabel="backend=sim · 状态驱动" />

      {status !== "ready" && (
        <div className="sim-cover">
          <span>{status === "loading" ? "加载同源 MJCF 资产用于状态渲染…" : error}</span>
        </div>
      )}
    </div>
  );
}
