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
  const [dual, setDual] = useState(false);
  const [swapped, setSwapped] = useState(false);
  const [thirdFps, setThirdFps] = useState<number | null>(null);
  const [egoFps, setEgoFps] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!thirdCanvasRef.current) return;
    return playJpegWs({
      url: buildVideoUrl(wsVideoUrl, sessionId, "camera_third"),
      canvas: thirdCanvasRef.current,
      onStatus: (status, error) => teleop.setMedia("panorama", { status, error }),
      onStats: ({ fps }) => setThirdFps(fps),
    }).close;
  }, [sessionId, wsVideoUrl, reloadKey]);

  useEffect(() => {
    if (!dual || !egoCanvasRef.current) return;
    return playJpegWs({
      url: buildVideoUrl(wsVideoUrl, sessionId, "camera_4"),
      canvas: egoCanvasRef.current,
      onStatus: (status, error) => teleop.setMedia("ego", { status, error }),
      onStats: ({ fps }) => setEgoFps(fps),
    }).close;
  }, [sessionId, wsVideoUrl, reloadKey, dual]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) stageRef.current?.requestFullscreen?.();
    else document.exitFullscreen?.();
  };

  const hasError = (dual && store.media.ego.status === "error") || store.media.panorama.status === "error";

  return (
    <>
      <label className="prepare-note">
        <input type="checkbox" checked={dual} onChange={(event) => {
          setSwapped(false);
          setDual(event.target.checked);
        }} /> 显示第一人称副画面
      </label>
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

        {dual && <div
          className={`media-slot ${swapped ? "main" : "pip"}`}
          onClick={!swapped ? () => setSwapped(true) : undefined}
        >
          <canvas ref={egoCanvasRef} className="media-video" />
          <div className="cam-label">
            <span className="dot" />
            第一人称 · camera_4{egoFps ? ` (${egoFps}fps)` : ""}
          </div>
          {!swapped && <span className="pip-hint">点击互换</span>}
        </div>}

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
    </>
  );
}
