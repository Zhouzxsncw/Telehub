"use client";

import { useEffect, useState } from "react";
import { teleop, useTeleop } from "@/lib/teleop/store";

const CLIP_LABELS: Record<string, string> = {
  kit_wave_gentle: "平稳挥手 (4.98s)",
  kit_wave_high: "高举挥手 (3.88s)",
  wave: "挥手 (wave)",
};

export default function MotionPanel({ readOnly = false }: { readOnly?: boolean }) {
  const store = useTeleop();
  const [elapsed, setElapsed] = useState(0);
  const motion = store.motion;

  useEffect(() => {
    if (!motion.active || !motion.startedAt) {
      setElapsed(0);
      return;
    }
    const timer = setInterval(() => {
      setElapsed((Date.now() - (motion.startedAt ?? Date.now())) / 1000);
    }, 100);
    return () => clearInterval(timer);
  }, [motion.active, motion.startedAt]);

  const vel = store.state?.loco.appliedVel ?? [0, 0, 0];
  const isStanding = Math.hypot(vel[0], vel[1], vel[2]) < 0.05;
  const estopped = store.estop.state !== "normal";
  const canPlay = !readOnly && !estopped && store.policyLive && isStanding && !motion.active;

  const playClip = (clipId: string) => {
    const t = teleop.getTransport();
    if (!t || !canPlay) return;
    t.sendMotion("play", clipId, { speed_scale: 1.0, blend_sec: 0.5 });
  };

  const cancel = () => {
    const t = teleop.getTransport();
    if (!t || !motion.active) return;
    t.sendMotion("cancel", motion.clipId ?? "wave", { blend_sec: 0.5 });
  };

  const pct =
    motion.active && motion.durationSec
      ? Math.min(100, (elapsed / motion.durationSec) * 100)
      : 0;

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        上肢数采回放 (motion)
        <span className="sp">
          <span className="mono" style={{ fontSize: 9.5, color: "#a9b4ad" }}>
            快捷键 RT+A · B 软停 · 0.5s 插值
          </span>
        </span>
      </div>
      <div className="panel-body">
        {motion.active ? (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 6 }}>
              <b>回放中：{CLIP_LABELS[motion.clipId ?? ""] ?? motion.clipId}</b>
              <span className="mono">
                {elapsed.toFixed(1)}s{motion.durationSec ? ` / ${motion.durationSec.toFixed(1)}s` : ""}
              </span>
            </div>
            <div className="progress">
              <i style={{ width: `${pct}%` }} />
            </div>
            <p className="prepare-note" style={{ marginTop: 6 }}>
              回放期间下肢已自动互锁（保持原地站立）。
            </p>
            <button
              type="button"
              className="btn danger block"
              style={{ marginTop: 8 }}
              disabled={readOnly}
              onClick={cancel}
            >
              取消回放（平滑回位）
            </button>
          </div>
        ) : (
          <div>
            {motion.availableClips.length === 0 ? (
              <p className="prepare-note">
                当前 B 端未挂载动作资产（available_clips 为空）。
              </p>
            ) : (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {motion.availableClips.map((clip) => (
                  <button
                    key={clip}
                    type="button"
                    className="btn primary"
                    style={{ flex: 1 }}
                    disabled={!canPlay}
                    onClick={() => playClip(clip)}
                  >
                    {CLIP_LABELS[clip] ?? clip}
                  </button>
                ))}
              </div>
            )}
            {!store.policyLive ? (
              <p className="prepare-note" style={{ marginTop: 6 }}>
                等待策略就绪（policy_live）后可触发。
              </p>
            ) : !isStanding ? (
              <p className="prepare-note" style={{ marginTop: 6 }}>
                行走中已互锁：请先松开 RT 停稳站立后再触发挥手。
              </p>
            ) : motion.lastStatus === "rejected" && motion.lastReason ? (
              <p className="wallet-warn" style={{ marginTop: 6 }}>
                上次触发被拒绝：{motion.lastReason}
              </p>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
