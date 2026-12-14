"use client";

import { MAPPING } from "@/lib/input/mapping";
import { useInput } from "@/lib/input/useInput";

const PAD_BTN_LABELS: Record<number, string> = {
  0: "A",
  1: "B/锁",
  2: "X",
  3: "Y",
  4: "LB",
  5: "RB",
  6: "LT",
  7: "RT",
  8: "Sel/停",
  9: "Start",
  10: "L3",
  11: "R3",
  12: "↑",
  13: "↓",
  14: "←抓",
  15: "→放",
};

export default function GamepadPage() {
  const { snapshot, intent } = useInput();
  const pad = snapshot.pad ?? { connected: false, id: "", mapping: "", axes: [0, 0, 0, 0], buttons: [] };

  return (
    <div className="page">
      <div className="page-head">
        <h1>手柄调试</h1>
        <div className="sp">
          <span className={pad.connected ? "chip ok" : "chip warn"}>
            <span className="dot" />
            {pad.connected ? "已连接" : "未连接"}
          </span>
        </div>
      </div>

      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="panel-head">TeleopIntent</div>
        <div className="panel-body kv">
          <span>SONIC mode / speed</span>
          <b className="mono">
            mode {intent.mode} · speed {intent.speed.toFixed(2)} m/s
          </b>
          <span>movement 单位向量</span>
          <b className="mono">
            [{intent.movement.map((v) => v.toFixed(2)).join(", ")}]
          </b>
          <span>facing 朝向向量</span>
          <b className="mono">
            [{intent.facing.map((v) => v.toFixed(2)).join(", ")}] ({((intent.facingYaw * 180) / Math.PI).toFixed(0)}°)
          </b>
          <span>状态</span>
          <b>
            {intent.deadman ? "deadman (LB/Shift) 已按下" : "deadman 未按下"} · 速度档{" "}
            {intent.speedLevel + 1}
          </b>
          <span>事件</span>
          <b className="mono">{intent.events.join(", ") || "—"}</b>
        </div>
      </section>

      <div className="pad-grid">
        <section className="panel">
          <div className="panel-head">轴</div>
          <div className="panel-body">
            {pad.axes.map((v, i) => {
              const left = v >= 0 ? 50 : 50 + v * 50;
              const width = Math.abs(v) * 50;
              return (
                <div className="axis-row" key={i}>
                  <span className="mono">AX{i}</span>
                  <div className="axis-track">
                    <span className="mid" />
                    <i style={{ left: `${left}%`, width: `${width}%` }} />
                  </div>
                  <span className="mono">{v.toFixed(2)}</span>
                </div>
              );
            })}

            <p className="section-label">按键</p>
            <div className="btn-grid">
              {pad.buttons.map((b, i) => (
                <span key={i} className={b.pressed ? "on" : ""}>
                  B{i}
                  {PAD_BTN_LABELS[i] ? ` ${PAD_BTN_LABELS[i]}` : ""}
                </span>
              ))}
              {pad.buttons.length === 0 && (
                <span style={{ border: 0, background: "none" }}>—</span>
              )}
            </div>

            <p className="section-label">设备</p>
            <div className="kv">
              <span>ID</span>
              <b className="mono" style={{ fontSize: 10 }}>
                {pad.id || "—"}
              </b>
              <span>映射模式</span>
              <b className="mono">{pad.mapping || "—"}</b>
              <span>轴数 / 按键数</span>
              <b className="mono">
                {pad.axes.length} / {pad.buttons.length}
              </b>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">默认映射</div>
          <div className="table map-table" style={{ border: 0, borderRadius: 0 }}>
            <div className="tr head">
              <span>输入</span>
              <span>动作</span>
            </div>
            {MAPPING.map(([input, action]) => (
              <div className="tr" key={input}>
                <span className="dim mono" style={{ fontSize: 10.5 }}>
                  {input}
                </span>
                <span>{action}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
