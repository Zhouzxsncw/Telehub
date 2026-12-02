"use client";

import { useEffect } from "react";
import { useInput } from "@/lib/input/useInput";
import { scheduleIdlePreload } from "@/lib/sim/assetCache";
import { useTeleop } from "@/lib/teleop/store";

export default function StatusBar() {
  const { snapshot } = useInput();
  const store = useTeleop();

  useEffect(() => {
    scheduleIdlePreload();
  }, []);
  const padConnected = !!snapshot.pad?.connected;
  const videoLat = store.media.ego.latencyMs ?? store.media.panorama.latencyMs;

  return (
    <footer className="statusbar">
      <span className="status-chip">
        <span
          className="dot"
          style={{ color: padConnected ? "var(--ok)" : "var(--muted)" }}
        />
        手柄 {padConnected ? "已连接" : "未检测到"}
      </span>
      <span className="status-chip">
        指令 <b>{store.cmd.hz || "—"}</b> Hz
      </span>
      <span className="status-chip">
        控制 <b>{store.cmd.latencyMs != null ? `${store.cmd.latencyMs} ms` : "—"}</b>
      </span>
      <span className="status-chip">
        视频 <b>{videoLat != null ? `${videoLat} ms` : "—"}</b>
      </span>
      <span className="sp" />
      <span className="status-chip mono" style={{ fontSize: 10 }}>
        web 0.2.0 · contract v2
      </span>
    </footer>
  );
}
