"use client";

import { useEffect, useState } from "react";
import { useTeleop } from "@/lib/teleop/store";

const SPEED_LABELS = ["慢", "中", "快"];

export default function Hud({
  videoLatencyMs,
  backendLabel,
}: {
  videoLatencyMs?: number | null;
  backendLabel?: string;
}) {
  const store = useTeleop();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (store.intercepts.length === 0) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [store.intercepts.length]);

  const deadman = !!store.intent?.deadman;
  const speedIdx = store.intent?.speedLevel ?? 1;
  const fsm = store.state?.loco.fsm ?? "—";
  const estopped =
    store.estop.state === "latched" ||
    store.estop.state === "sending" ||
    store.estop.state === "hardware_tripped" ||
    store.session.state === "estopped";

  const recentIntercept = store.intercepts.find((i) => now - i.t < 3500);
  const clamped = store.state?.safety.clamped ?? [];

  return (
    <div className={`hud${estopped ? " hud-estop" : ""}`}>
      <div className="hud-top">
        <div className="hud-pills">
          <span className={`hud-pill${deadman ? " live" : ""}`}>
            <span className="dot" />
            {deadman ? "使能中" : "待使能 (LB/空格)"}
          </span>
          <span className="hud-pill mono">FSM: {fsm}</span>
          <span className="hud-pill">档位 {SPEED_LABELS[speedIdx]}</span>
          {backendLabel && <span className="hud-pill mono">{backendLabel}</span>}
        </div>

        <div className="hud-pills">
          {videoLatencyMs != null && (
            <span className="hud-pill mono">视频 {videoLatencyMs}ms</span>
          )}
          <span className="hud-pill mono">
            控制 {store.cmd.latencyMs != null ? `${store.cmd.latencyMs}ms` : "—"}
          </span>
        </div>
      </div>

      {estopped && (
        <div className="hud-estop-banner">
          {store.estop.state === "hardware_tripped" ? "硬件急停已触发" : "急停中 · 指令已切断"}
        </div>
      )}

      <div className="hud-bottom">
        {recentIntercept ? (
          <div className="hud-toast warn">
            ⚠ [{recentIntercept.hop} · {recentIntercept.rule}] {recentIntercept.detail} →{" "}
            {recentIntercept.action}
          </div>
        ) : clamped.length > 0 ? (
          <div className="hud-toast">
            ⚠ 限幅中：{clamped.join(", ")}
          </div>
        ) : null}
      </div>
    </div>
  );
}
