"use client";

import { useEffect, useRef, useState } from "react";
import { getWsBase } from "@/lib/api/client";
import { playJpegWs } from "@/lib/media/jpegWs";
import { playWhep } from "@/lib/media/whep";
import { teleop, useTeleop } from "@/lib/teleop/store";
import Hud from "./Hud";

function resolveWsUrl(rawUrl: string): string {
  if (/^wss?:\/\//i.test(rawUrl)) return rawUrl;
  const base = getWsBase();
  return `${base}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;
}

/**
 * 真机远程遥操视图（mvp_python_react.md §1 & §6.4）：
 * - 主画面：房间全景摄像头（MediaMTX WebRTC WHEP）
 * - 画中画小窗：机器人第一人称相机（/ws/video 10Hz Binary JPEG，兼容 Legacy JSON）
 * - 点击小窗可互换主副画面，双击全屏
 */
export default function MediaView({
  sessionId,
  wsVideoUrl,
  panoramicWhepUrl,
}: {
  sessionId: string;
  wsVideoUrl?: string;
  panoramicWhepUrl?: string | null;
}) {
  const store = useTeleop();
  const egoCanvasRef = useRef<HTMLCanvasElement>(null);
  const panoVideoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [swapped, setSwapped] = useState(false);
  const [egoFps, setEgoFps] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const closers: (() => void)[] = [];

    // 1) 第一人称相机：Binary JPEG /ws/video?cam=camera_4
    if (egoCanvasRef.current) {
      const base = wsVideoUrl
        ? resolveWsUrl(wsVideoUrl)
        : `${getWsBase()}/ws/video?session_id=${encodeURIComponent(sessionId)}`;
      const u = new URL(base);
      u.searchParams.set("session_id", sessionId);
      u.searchParams.set("cam", "camera_4");
      const h = playJpegWs({
        url: u.toString(),
        canvas: egoCanvasRef.current,
        onStatus: (status, error) => teleop.setMedia("ego", { status, error }),
        onStats: ({ fps }) => setEgoFps(fps),
      });
      closers.push(h.close);
    }

    // 2) 全景摄像头：MediaMTX WebRTC WHEP（若未配置 URL 则自动用模拟流）
    if (panoVideoRef.current) {
      void playWhep({
        url: panoramicWhepUrl ?? null,
        label: "房间全景 · MediaMTX WHEP (S→A)",
        video: panoVideoRef.current,
        onStatus: (status, error) => teleop.setMedia("panorama", { status, error }),
        onLatency: (latencyMs) => teleop.setMedia("panorama", { latencyMs }),
      }).then((h) => {
        if (cancelled) h.close();
        else closers.push(h.close);
      });
    }

    return () => {
      cancelled = true;
      closers.forEach((fn) => fn());
    };
  }, [sessionId, wsVideoUrl, panoramicWhepUrl, reloadKey]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) stageRef.current?.requestFullscreen?.();
    else document.exitFullscreen?.();
  };

  const hasError = store.media.ego.status === "error" || store.media.panorama.status === "error";

  return (
    <div className="media-stage" ref={stageRef} onDoubleClick={toggleFullscreen}>
      {/* 主画面默认：房间全景 WebRTC */}
      <div
        className={`media-slot ${swapped ? "pip" : "main"}`}
        onClick={swapped ? () => setSwapped(false) : undefined}
      >
        <video ref={panoVideoRef} className="media-video" autoPlay muted playsInline />
        <div className="cam-label">
          <span className="dot" />
          房间全景 · WebRTC WHEP (S→A)
          {store.media.panorama.latencyMs != null && ` · ${store.media.panorama.latencyMs}ms`}
        </div>
        {swapped && <span className="pip-hint">点击互换</span>}
      </div>

      {/* 画中画默认：第一人称 Binary JPEG */}
      <div
        className={`media-slot ${swapped ? "main" : "pip"}`}
        onClick={!swapped ? () => setSwapped(true) : undefined}
      >
        <canvas ref={egoCanvasRef} className="media-video" />
        <div className="cam-label">
          <span className="dot" />
          第一人称 · /ws/video{egoFps ? ` (${egoFps}fps)` : ""}
        </div>
        {!swapped && <span className="pip-hint">点击互换</span>}
      </div>

      <Hud
        videoLatencyMs={store.media.panorama.latencyMs}
        backendLabel="Real G1 · WHEP + /ws/video"
      />

      {hasError && (
        <div className="media-err-bar">
          <span>
            ⚠ 媒体流异常（不阻塞控制面）：{store.media.ego.error || store.media.panorama.error}
          </span>
          <button type="button" className="btn" onClick={() => setReloadKey((k) => k + 1)}>
            重试媒体
          </button>
        </div>
      )}
    </div>
  );
}
