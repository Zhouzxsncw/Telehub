"use client";

import { PRACTICE_LIMITS } from "@/lib/sim/practice";
import { teleop, useTeleop } from "@/lib/teleop/store";

const SPEEDS = ["慢", "中", "快"] as const;

function VelRow({
  label,
  unit,
  limit,
  cmd,
  applied,
  meas,
  clamped,
}: {
  label: string;
  unit: string;
  limit: number;
  cmd: number;
  applied: number;
  meas: number;
  clamped: boolean;
}) {
  const pct = (v: number) => Math.min(100, (Math.abs(v) / Math.max(limit, 0.01)) * 100);
  return (
    <div className={`vel-row${clamped ? " clamped" : ""}`}>
      <div className="vel-head">
        <span className="mono">
          {label} {clamped ? "⚠" : ""}
        </span>
        <span className="mono vel-nums" title="请求 / 放行 / 实测">
          {cmd.toFixed(2)} / <b>{applied.toFixed(2)}</b> / {meas.toFixed(2)} {unit}
        </span>
      </div>
      <div className="vel-track">
        <i className="vel-cmd" style={{ width: `${pct(cmd)}%` }} />
        <i className="vel-applied" style={{ width: `${pct(applied)}%` }} />
        <i className="vel-meas" style={{ left: `${pct(meas)}%` }} />
      </div>
    </div>
  );
}

export default function LocoPanel({ readOnly = false }: { readOnly?: boolean }) {
  const store = useTeleop();
  const limits = store.hello?.loco.limits ?? PRACTICE_LIMITS;
  const cmdVel = store.state?.loco.cmdVel ?? [
    store.intent?.loco.vx ?? 0,
    store.intent?.loco.vy ?? 0,
    store.intent?.loco.wz ?? 0,
  ];
  const appliedVel = store.state?.loco.appliedVel ?? [0, 0, 0];
  const measVel = store.state?.loco.measVel ?? [0, 0, 0];
  const clamped = store.state?.safety.clamped ?? [];
  const speedLevel = store.intent?.speedLevel ?? 1;

  const setSpeed = (idx: 0 | 1 | 2) => {
    if (readOnly) return;
    teleop.getReader()?.setSpeedLevel(idx);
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
        行走控制
        <span className="sp">
          <span style={{ fontSize: 9.5, color: "#a9b4ad" }}>请求 / 放行 / 实测</span>
        </span>
      </div>
      <div className="panel-body">
        <VelRow
          label="vx"
          unit="m/s"
          limit={limits.vx}
          cmd={cmdVel[0]}
          applied={appliedVel[0]}
          meas={measVel[0]}
          clamped={clamped.includes("vx")}
        />
        <VelRow
          label="vy"
          unit="m/s"
          limit={limits.vy}
          cmd={cmdVel[1]}
          applied={appliedVel[1]}
          meas={measVel[1]}
          clamped={clamped.includes("vy")}
        />
        <VelRow
          label="wz"
          unit="rad/s"
          limit={limits.wz}
          cmd={cmdVel[2]}
          applied={appliedVel[2]}
          meas={measVel[2]}
          clamped={clamped.includes("wz")}
        />

        <p className="section-label">速度档（1 / 2 / 3 或 D-pad ↑↓）</p>
        <div className="seg">
          {SPEEDS.map((label, idx) => (
            <button
              key={label}
              type="button"
              disabled={readOnly}
              className={speedLevel === idx ? "active" : ""}
              onClick={() => setSpeed(idx as 0 | 1 | 2)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
