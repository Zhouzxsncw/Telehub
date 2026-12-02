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
    if (store.intercepts.length === 0 && !store.harness.releasedAt) return;
    const t = setInterval(() => setNow(Date.now()), 300);
    return () => clearInterval(t);
  }, [store.intercepts.length, store.harness.releasedAt]);

  const stabilizing =
    store.harness.enabled === false &&
    store.harness.releasedAt != null &&
    now - store.harness.releasedAt < 1500;

  const deadman = !!store.intent?.deadman;
  const speedIdx = store.intent?.speedLevel ?? 1;
  const fsm = store.state?.loco.fsm ?? "—";
  const sonicMode = store.intent?.mode ?? 0;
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
            {deadman ? "使能中 (RT/Shift)" : "待使能 (RT/Shift)"}
          </span>
          {!store.policyLive && (
            <span className="hud-pill" style={{ background: "rgba(186, 98, 14, 0.88)" }}>
              策略预热中 (心跳保活)
            </span>
          )}
          {store.hello?.backend === "sim" && store.harness.enabled !== null && (
            <span
              className={`hud-pill${store.harness.enabled ? "" : " live"}`}
              style={store.harness.enabled ? { background: "rgba(186, 98, 14, 0.88)" } : undefined}
            >
              {store.harness.enabled
                ? "绳：挂住（请先放绳）"
                : stabilizing
                  ? "绳：已放（站稳 1.5s…）"
                  : "绳：已放"}
            </span>
          )}
          {store.motion.active && (
            <span className="hud-pill live">
              上肢回放中 ({store.motion.clipId}) · 行走互锁
            </span>
          )}
          <span className="hud-pill mono">
            mode {sonicMode} · {fsm}
          </span>
          <span className="hud-pill">档位 {SPEED_LABELS[speedIdx]}</span>
          {backendLabel && <span className="hud-pill mono">{backendLabel}</span>}
        </div>

        <div className="hud-pills">
          {videoLatencyMs != null && (
            <span className="hud-pill mono">视频 {videoLatencyMs}ms</span>
          )}
          <span className="hud-pill mono">
            RTT {store.links.browser_a.rttMs != null ? `${store.links.browser_a.rttMs}ms` : "—"}
          </span>
        </div>
      </div>

      {estopped && (
        <div className="hud-estop-banner">
          {store.estop.state === "hardware_tripped" ? "硬件急停已触发" : "急停已锁存 · 指令已切断"}
        </div>
      )}

      <div className="hud-bottom">
        {recentIntercept ? (
          <div className="hud-toast warn">
            ⚠ [{recentIntercept.hop} · {recentIntercept.rule}] {recentIntercept.detail} →{" "}
            {recentIntercept.action}
          </div>
        ) : clamped.length > 0 ? (
          <div className="hud-toast">⚠ 限幅中：{clamped.join(", ")}</div>
        ) : null}
      </div>
    </div>
  );
}
