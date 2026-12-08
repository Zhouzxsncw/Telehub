"use client";

import { useEffect, useRef, useState } from "react";
import { getWsBase } from "@/lib/api/client";
import { playJpegWs } from "@/lib/media/jpegWs";
import StationPanorama from "./StationPanorama";

import { teleop, useTeleop } from "@/lib/teleop/store";
import Hud from "./Hud";

function onPanoramaStatus(status: "connecting" | "live" | "error", error?: string) {
  teleop.setMedia("panorama", { status, error });
}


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
  stationId,
  sessionId,
  wsVideoUrl,
  panoramicWhepUrl,
}: {
  stationId: string;
  sessionId: string;
  wsVideoUrl?: string;
  panoramicWhepUrl?: string | null;
}) {
  const store = useTeleop();
  const egoCanvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [swapped, setSwapped] = useState(false);
  const [egoFps, setEgoFps] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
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

    return () => {
      closers.forEach((fn) => fn());
    };
  }, [sessionId, wsVideoUrl, reloadKey]);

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
        <StationPanorama key={reloadKey} stationId={stationId} whepUrl={panoramicWhepUrl}
          onStatus={onPanoramaStatus} />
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
        backendLabel="Real G1 · L515 + /ws/video"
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
