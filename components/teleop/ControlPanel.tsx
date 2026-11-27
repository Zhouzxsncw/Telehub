"use client";

import { useState } from "react";
import { useInput } from "@/lib/input/useInput";

const SPEEDS = ["慢", "中", "快"];
const ARMS = ["左", "右", "双臂"];

const SIM_KEYS: [string, string][] = [
  ["W / S", "肩部前后"],
  ["A / D", "底座旋转"],
  ["↑ / ↓", "肘部"],
  ["← / →", "腕部"],
  ["Q / E", "夹爪开合"],
];

export default function ControlPanel({
  mode = "real",
  active = true,
}: {
  mode?: "sim" | "real";
  active?: boolean;
}) {
  const { snapshot } = useInput();
  const pad = snapshot.pad ?? { connected: false, buttons: [] };
  const [speed, setSpeed] = useState("中");
  const [arm, setArm] = useState("右");

  const armed = active && pad.connected && !!pad.buttons[4]?.pressed;

  const stateText = !active
    ? "会话未启动"
    : armed
      ? "已使能 · 遥操中"
      : pad.connected
        ? "待使能 · 按住 LB"
        : "未检测到手柄";
  const stateNote = !active ? "待启动" : armed ? "deadman" : pad.connected ? "LB" : "接入手柄";

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        控制
        <span className="sp">
          <span style={{ fontSize: 9.5, color: "#a9b4ad" }}>
            {mode === "sim" ? "示例 · 关节直控" : "Xbox"}
          </span>
        </span>
      </div>
      <div className="panel-body">
        {mode === "sim" ? (
          <>
            <p className="section-label">键盘映射（无手柄时）</p>
            <div className="kv" style={{ fontSize: 10.5 }}>
              {SIM_KEYS.map(([key, action]) => (
                <FragmentRow key={key} keyLabel={key} action={action} />
              ))}
            </div>
          </>
        ) : (
          <>
            <p className="section-label">速度档</p>
            <div className="seg">
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  className={s === speed ? "active" : ""}
                  onClick={() => setSpeed(s)}
                >
                  {s}
                </button>
              ))}
            </div>

            <p className="section-label">控制臂</p>
            <div className="seg">
              {ARMS.map((a) => (
                <button
                  key={a}
                  className={a === arm ? "active" : ""}
                  onClick={() => setArm(a)}
                >
                  {a}
                </button>
              ))}
            </div>

            <p className="section-label">夹爪</p>
            <div className="grip-bar">
              L
              <div className="track">
                <i style={{ width: "60%" }} />
              </div>
              <span className="mono">60</span>
            </div>
            <div className="grip-bar">
              R
              <div className="track">
                <i style={{ width: "4%" }} />
              </div>
              <span className="mono">0</span>
            </div>
          </>
        )}

        <div className={armed ? "state-pill" : "state-pill pending"}>
          <span className="dot" />
          {stateText}
          <small>{stateNote}</small>
        </div>
      </div>
    </section>
  );
}

function FragmentRow({ keyLabel, action }: { keyLabel: string; action: string }) {
  return (
    <>
      <span className="mono">{keyLabel}</span>
      <b style={{ fontWeight: 400 }}>{action}</b>
    </>
  );
}
