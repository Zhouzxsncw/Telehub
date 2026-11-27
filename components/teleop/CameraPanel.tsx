"use client";

import { useRef } from "react";
import type { CameraSpec } from "./layout";
import Robot from "./Robot";
import { ExpandIcon } from "@/components/shell/icons";

export default function CameraPanel({
  cam,
  transport = "local_render",
  hint = "按住 LB 使能 · 松开零速",
  status = "M2 接入仿真相机",
}: {
  cam: CameraSpec;
  transport?: string;
  hint?: string;
  status?: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      viewport.current?.requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        <span>{cam.label}</span>
        <span className="sp">
          <span style={{ fontSize: 9.5, color: "#a9b4ad", textTransform: "none" }}>
            {transport}
          </span>
          <button className="icon-btn" title="全屏" onClick={toggleFullscreen}>
            <ExpandIcon />
          </button>
        </span>
      </div>

      <div className="viewport" ref={viewport}>
        <div className="scene" />
        <div className="floor" />
        <div className="horizon" />

        {cam.primary ? (
          <>
            <Robot />
            <div className="reticle">
              <i />
            </div>
          </>
        ) : (
          <>
            <div className="crate a" />
            <div className="crate b" />
            <Robot small />
          </>
        )}

        <div className="vignette" />
        <div className="cam-label">
          <span className="dot" />
          {cam.id}_cam
        </div>
        <div className="cam-badges">
          <span>RGB</span>
          <span>{cam.resolution}</span>
          <span>{cam.fps}fps</span>
        </div>
        <div className="cam-hint">{hint}</div>
        <div className="cam-status">{status}</div>
      </div>
    </section>
  );
}
