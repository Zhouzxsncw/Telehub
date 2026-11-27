"use client";

import { useGamepad } from "@/components/teleop/useGamepad";

export default function StatusBar() {
  const pad = useGamepad(150);

  return (
    <footer className="statusbar">
      <span className="status-chip">
        <span
          className="dot"
          style={{ color: pad.connected ? "var(--ok)" : "var(--muted)" }}
        />
        手柄 {pad.connected ? "已连接" : "未检测到"}
      </span>
      <span className="status-chip">
        指令 <b>50</b> Hz
      </span>
      <span className="status-chip">
        控制 <b>—</b>
      </span>
      <span className="status-chip">
        视频 <b>—</b>
      </span>
      <span className="status-chip">
        GPU 池 <b className="accent">3/8</b> 空闲
      </span>
      <span className="sp" />
      <span className="status-chip mono" style={{ fontSize: 10 }}>
        web 0.1.0 · contract v1
      </span>
    </footer>
  );
}
