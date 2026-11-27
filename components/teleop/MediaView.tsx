"use client";

import { useEffect, useRef, useState } from "react";
import { sessionsApi } from "@/lib/api/sessions";
import { playWhep, type WhepHandle } from "@/lib/media/whep";
import { teleop, useTeleop } from "@/lib/teleop/store";
import Hud from "./Hud";

export default function MediaView({ sessionId }: { sessionId: string }) {
  const store = useTeleop();
  const egoVideoRef = useRef<HTMLVideoElement>(null);
  const panoVideoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [swapped, setSwapped] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const handles: WhepHandle[] = [];

    const start = async () => {
      try {
        const res = await sessionsApi.media(sessionId);
        if (cancelled) return;
        const egoCam = res.cameras.find((c) => c.id === "ego");
        const panoCam = res.cameras.find((c) => c.id === "panorama");

        if (egoVideoRef.current) {
          const h = await playWhep({
            url: egoCam?.whepUrl ?? null,
            token: egoCam?.token,
            label: "第一人称 · ego (C→B→A)",
            video: egoVideoRef.current,
            onStatus: (status, error) => teleop.setMedia("ego", { status, error }),
            onLatency: (latencyMs) => teleop.setMedia("ego", { latencyMs }),
          });
          if (cancelled) h.close();
          else handles.push(h);
        }

        if (panoVideoRef.current) {
          const h = await playWhep({
            url: panoCam?.whepUrl ?? null,
            token: panoCam?.token,
            label: "全景 · panorama (S→A)",
            video: panoVideoRef.current,
            onStatus: (status, error) => teleop.setMedia("panorama", { status, error }),
            onLatency: (latencyMs) => teleop.setMedia("panorama", { latencyMs }),
          });
          if (cancelled) h.close();
          else handles.push(h);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "MEDIA_UNAVAILABLE";
        teleop.setMedia("ego", { status: "error", error: msg });
        teleop.setMedia("panorama", { status: "error", error: msg });
      }
    };

    void start();
    return () => {
      cancelled = true;
      handles.forEach((h) => h.close());
    };
  }, [sessionId, reloadKey]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) stageRef.current?.requestFullscreen?.();
    else document.exitFullscreen?.();
  };

  const primaryLat = swapped ? store.media.panorama.latencyMs : store.media.ego.latencyMs;
  const hasError = store.media.ego.status === "error" || store.media.panorama.status === "error";

  return (
    <div className="media-stage" ref={stageRef} onDoubleClick={toggleFullscreen}>
      <div className={`media-slot ${swapped ? "pip" : "main"}`} onClick={swapped ? () => setSwapped(false) : undefined}>
        <video ref={egoVideoRef} className="media-video" autoPlay muted playsInline />
        <div className="cam-label">
          <span className="dot" />
          第一人称 · ego (C→B→A)
          {store.media.ego.latencyMs != null && ` · ${store.media.ego.latencyMs}ms`}
        </div>
      </div>

      <div className={`media-slot ${swapped ? "main" : "pip"}`} onClick={!swapped ? () => setSwapped(true) : undefined}>
        <video ref={panoVideoRef} className="media-video" autoPlay muted playsInline />
        <div className="cam-label">
          <span className="dot" />
          全景 · panorama (S→A)
          {store.media.panorama.latencyMs != null && ` · ${store.media.panorama.latencyMs}ms`}
        </div>
        {!swapped && <span className="pip-hint">点击互换</span>}
      </div>

      <Hud videoLatencyMs={primaryLat} backendLabel="real · WHEP" />

      {hasError && (
        <div className="media-err-bar">
          <span>⚠ 媒体流异常（不阻塞控制面）：{store.media.ego.error || store.media.panorama.error}</span>
          <button type="button" className="btn" onClick={() => setReloadKey((k) => k + 1)}>
            重试媒体
          </button>
        </div>
      )}
    </div>
  );
}
