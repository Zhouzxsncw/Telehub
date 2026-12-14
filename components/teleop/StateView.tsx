"use client";

import { useEffect, useRef, useState } from "react";
import { getWsBase } from "@/lib/api/client";
import { playJpegWs } from "@/lib/media/jpegWs";
import { teleop, useTeleop } from "@/lib/teleop/store";
import Hud from "./Hud";

type SimCamPreset = "orbit" | "vla_overview_cam" | "vla_closeup_cam" | "dining_table_72x75" | "top_down";

const CAM_PRESETS: { id: SimCamPreset; label: string }[] = [
  { id: "orbit", label: "自由跟随" },
  { id: "vla_overview_cam", label: "客厅全局" },
  { id: "vla_closeup_cam", label: "桌面近景" },
  { id: "dining_table_72x75", label: "餐桌" },
  { id: "top_down", label: "俯视" },
];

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
 * 云端仿真多视角视图（仅用于云仿真；物理真机走 MediaView 固定全景相机）：
 * - 主画面默认：第三视角（1280×720 16:9，支持左键拖拽旋转、滚轮缩放、双击复位与场景固定机位一键切换）
 * - 画中画可选：第一人称（camera_4 · 永远锁定 head_camera，不受拖拽影响），点击小窗可互换主副画面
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
  const [activeCam, setActiveCam] = useState<SimCamPreset>("vla_overview_cam");
  const [dragging, setDragging] = useState(false);
  const [thirdFps, setThirdFps] = useState<number | null>(null);
  const [egoFps, setEgoFps] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const dragRef = useRef<{
    active: boolean;
    lastX: number;
    lastY: number;
    accAz: number;
    accEl: number;
    lastSentAt: number;
  }>({ active: false, lastX: 0, lastY: 0, accAz: 0, accEl: 0, lastSentAt: 0 });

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

  const selectPreset = (preset: SimCamPreset) => {
    setActiveCam(preset);
    const transport = teleop.getTransport();
    if (!transport?.sendSimCamera) return;
    if (preset === "orbit") {
      transport.sendSimCamera({ mode: "orbit", reset: true });
    } else {
      transport.sendSimCamera({ mode: "fixed", name: preset });
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || swapped) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      lastX: e.clientX,
      lastY: e.clientY,
      accAz: 0,
      accEl: 0,
      lastSentAt: performance.now(),
    };
    setDragging(true);
    setActiveCam("orbit");
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    const dx = e.clientX - d.lastX;
    const dy = e.clientY - d.lastY;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    d.accAz += -dx * 0.35;
    d.accEl += -dy * 0.28;
    const now = performance.now();
    if (now - d.lastSentAt >= 45 && (Math.abs(d.accAz) > 0.1 || Math.abs(d.accEl) > 0.1)) {
      teleop.getTransport()?.sendSimCamera?.({
        mode: "orbit",
        d_azimuth: d.accAz,
        d_elevation: d.accEl,
      });
      d.accAz = 0;
      d.accEl = 0;
      d.lastSentAt = now;
    }
  };

  const handlePointerUp = () => {
    const d = dragRef.current;
    if (!d.active) return;
    if (Math.abs(d.accAz) > 0.1 || Math.abs(d.accEl) > 0.1) {
      teleop.getTransport()?.sendSimCamera?.({
        mode: "orbit",
        d_azimuth: d.accAz,
        d_elevation: d.accEl,
      });
    }
    d.active = false;
    d.accAz = 0;
    d.accEl = 0;
    setDragging(false);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (swapped) return;
    e.preventDefault();
    const delta = Math.sign(e.deltaY) * 0.25;
    setActiveCam("orbit");
    teleop.getTransport()?.sendSimCamera?.({
      mode: "orbit",
      d_distance: delta,
    });
  };

  const handleResetView = () => {
    if (swapped) return;
    setActiveCam("orbit");
    teleop.getTransport()?.sendSimCamera?.({ mode: "orbit", reset: true });
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) stageRef.current?.requestFullscreen?.();
    else document.exitFullscreen?.();
  };

  const hasError = (dual && store.media.ego.status === "error") || store.media.panorama.status === "error";

  return (
    <div className="media-stage" ref={stageRef}>
      <div
        className={`media-slot ${swapped ? "pip" : "main"}`}
        style={swapped ? { bottom: 48 } : undefined}
        onClick={swapped ? () => setSwapped(false) : undefined}
      >
        <canvas
          ref={thirdCanvasRef}
          className="media-video"
          style={!swapped ? { cursor: dragging ? "grabbing" : "grab" } : undefined}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
          onDoubleClick={handleResetView}
        />
        <div className="cam-label">
          <span className="dot" />
          第三视角{thirdFps ? ` · ${thirdFps}fps` : ""}
          {!swapped && " · 左键拖拽旋转 / 滚轮缩放"}
        </div>
      </div>

      {dual && (
        <div
          className={`media-slot ${swapped ? "main" : "pip"}`}
          style={!swapped ? { bottom: 48 } : undefined}
          onClick={!swapped ? () => setSwapped(true) : undefined}
        >
          <canvas ref={egoCanvasRef} className="media-video" />
          <div className="cam-label">
            <span className="dot" />
            第一人称 VLA{egoFps ? ` · ${egoFps}fps` : ""}
          </div>
        </div>
      )}

      <Hud backendLabel="Cloud Sim · 多视角" />

      {/* 右下角云仿真视角快捷切换胶囊（对齐本地 GPU 沙盒交互） */}
      <div
        style={{
          position: "absolute",
          right: 12,
          bottom: 10,
          zIndex: 6,
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          padding: "4px 6px",
          borderRadius: 999,
          background: "rgba(15, 23, 20, 0.72)",
          backdropFilter: "blur(6px)",
          border: "1px solid rgba(255, 255, 255, 0.16)",
        }}
      >
        {CAM_PRESETS.map((p) => {
          const on = !swapped && activeCam === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setSwapped(false);
                selectPreset(p.id);
              }}
              style={{
                border: 0,
                borderRadius: 999,
                padding: "3px 10px",
                fontSize: 11,
                fontWeight: on ? 600 : 500,
                cursor: "pointer",
                background: on ? "#16a34a" : "transparent",
                color: on ? "#ffffff" : "rgba(255, 255, 255, 0.85)",
                transition: "background 0.15s ease",
              }}
            >
              {p.label}
            </button>
          );
        })}
        <span style={{ width: 1, height: 14, background: "rgba(255,255,255,0.2)", margin: "0 2px" }} />
        <button
          type="button"
          onClick={() => {
            setSwapped(false);
            setDual((v) => !v);
          }}
          style={{
            border: 0,
            borderRadius: 999,
            padding: "3px 10px",
            fontSize: 11,
            fontWeight: dual ? 600 : 500,
            cursor: "pointer",
            background: dual ? "rgba(22, 163, 74, 0.85)" : "transparent",
            color: "#ffffff",
          }}
        >
          第一人称画中画
        </button>
        <button
          type="button"
          onClick={toggleFullscreen}
          style={{
            border: 0,
            borderRadius: 999,
            padding: "3px 8px",
            fontSize: 11,
            cursor: "pointer",
            background: "transparent",
            color: "rgba(255, 255, 255, 0.82)",
          }}
        >
          全屏
        </button>
      </div>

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
