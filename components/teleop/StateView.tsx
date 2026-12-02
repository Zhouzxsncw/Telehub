"use client";

import { useEffect, useRef, useState } from "react";
import { getWsBase } from "@/lib/api/client";
import { playJpegWs } from "@/lib/media/jpegWs";
import { teleop, useTeleop } from "@/lib/teleop/store";
import Hud from "./Hud";

function buildVideoUrl(rawUrl: string | undefined, sessionId: string, cam: string): string {
  const base = rawUrl
    ? /^wss?:\/\//i.test(rawUrl)
      ? rawUrl
      : `${getWsBase()}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`
    : `${getWsBase()}/ws/video?session_id=${encodeURIComponent(sessionId)}`;
  const u = new URL(base);
  u.searchParams.set("session_id", sessionId);
  u.searchParams.set("cam", cam);
  return u.toString();
}

/**
 * 云端仿真双相机视图（A↔B 协议 v1.3 §1）：
 * - 主画面默认：第三视角（/ws/video?session_id=<SID>&cam=camera_third · 10 Hz Binary JPEG）
 * - 画中画默认：第一人称（/ws/video?session_id=<SID>&cam=camera_4 · 10 Hz Binary JPEG）
 * - 点击小窗可互换主副画面，双击全屏
 */
export default function StateView({
  sessionId,
  wsVideoUrl,
}: {
  sessionId: string;
  wsVideoUrl?: string;
}) {
  const store = useTeleop();
  const thirdCanvasRef = useRef<HTMLCanvasElement>(null);
  const egoCanvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [swapped, setSwapped] = useState(false);
  const [thirdFps, setThirdFps] = useState<number | null>(null);
  const [egoFps, setEgoFps] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const closers: (() => void)[] = [];

    if (thirdCanvasRef.current) {
      const hThird = playJpegWs({
        url: buildVideoUrl(wsVideoUrl, sessionId, "camera_third"),
        canvas: thirdCanvasRef.current,
        onStatus: (st, err) => teleop.setMedia("panorama", { status: st, error: err }),
        onStats: ({ fps }) => setThirdFps(fps),
      });
      closers.push(hThird.close);
    }

    if (egoCanvasRef.current) {
      const hEgo = playJpegWs({
        url: buildVideoUrl(wsVideoUrl, sessionId, "camera_4"),
        canvas: egoCanvasRef.current,
        onStatus: (st, err) => teleop.setMedia("ego", { status: st, error: err }),
        onStats: ({ fps }) => setEgoFps(fps),
      });
      closers.push(hEgo.close);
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
      <div
        className={`media-slot ${swapped ? "pip" : "main"}`}
        onClick={swapped ? () => setSwapped(false) : undefined}
      >
        <canvas ref={thirdCanvasRef} className="media-video" />
        <div className="cam-label">
          <span className="dot" />
          第三视角 · camera_third{thirdFps ? ` (${thirdFps}fps)` : ""}
        </div>
        {swapped && <span className="pip-hint">点击互换</span>}
      </div>

      <div
        className={`media-slot ${swapped ? "main" : "pip"}`}
        onClick={!swapped ? () => setSwapped(true) : undefined}
      >
        <canvas ref={egoCanvasRef} className="media-video" />
        <div className="cam-label">
          <span className="dot" />
          第一人称 · camera_4{egoFps ? ` (${egoFps}fps)` : ""}
        </div>
        {!swapped && <span className="pip-hint">点击互换</span>}
      </div>

      <Hud backendLabel="Cloud Sim · v1.3 双相机" />

      {hasError && (
        <div className="media-err-bar">
          <span>
            ⚠ 仿真视频流异常（不阻塞控制面）：{store.media.panorama.error || store.media.ego.error}
          </span>
          <button type="button" className="btn" onClick={() => setReloadKey((k) => k + 1)}>
            重试视频
          </button>
        </div>
      )}
    </div>
  );
}
