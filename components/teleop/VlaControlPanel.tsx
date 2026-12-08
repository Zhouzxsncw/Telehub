"use client";

import { useState } from "react";
import { teleop, useTeleop } from "@/lib/teleop/store";

const PRESET_PROMPTS = [
  "pick up the red cup on the table",
  "grasp the bottle and place it on the tray",
  "wave right hand and hold steady",
];

export default function VlaControlPanel({ readOnly = false }: { readOnly?: boolean }) {
  const store = useTeleop();
  const [prompt, setPrompt] = useState(store.vla.prompt || PRESET_PROMPTS[0]);

  if (!store.vla.attached) {
    return (
      <section className="panel">
        <div className="panel-head">
          <span>VLA 自主抓取热切换</span>
          <span className="pill purple">未挂载 VLA</span>
        </div>
        <div className="panel-body">
          <p className="prepare-note" style={{ margin: 0 }}>
            当前会话以纯 SONIC 遥操运行。如需体验「手柄走到桌前 → 一键切换 VLA 抓取」，请在启动会话前挂载已验签的 VLA 策略包。
          </p>
        </div>
      </section>
    );
  }

  const measVel = store.state?.loco.measVel ?? [0, 0, 0];
  const speedMag = Math.hypot(measVel[0], measVel[1]);
  const isStanding = speedMag <= 0.08;
  const harnessBlocking = store.route === "sim" && store.harness.enabled !== false;
  const estopBlocking = store.estop.state !== "normal";
  const canSwitchToVla =
    !readOnly &&
    store.policyLive &&
    store.vla.ready &&
    !store.vla.active &&
    isStanding &&
    !harnessBlocking &&
    !estopBlocking &&
    Boolean(prompt.trim());

  const handleSwitch = (target: "teleop" | "vla") => {
    const transport = teleop.getTransport();
    if (!transport?.switchControl) return;
    transport.switchControl(target, target === "vla" ? prompt.trim() : "");
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <span>VLA 热切换 (64+7+7)</span>
        <span className={`pill ${store.vla.active ? "info" : store.vla.ready ? "ok" : "warn"}`}>
          <span className="dot" />
          {store.vla.active
            ? "VLA 自主接管中"
            : store.vla.ready
              ? "SONIC 遥操中 · VLA 待命"
              : "VLA 预热中…"}
        </span>
      </div>

      <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
          挂载策略：{store.vla.policyName ?? `#${store.vla.policyId}`}
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
          自然语言指令 (Prompt)
          <input
            className="input"
            value={prompt}
            disabled={readOnly || store.vla.active}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="例如：pick up the red cup on the table"
          />
        </label>

        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {PRESET_PROMPTS.map((p) => (
            <button
              key={p}
              type="button"
              className="btn"
              disabled={readOnly || store.vla.active}
              style={{ height: 22, padding: "0 7px", fontSize: 10.5 }}
              onClick={() => setPrompt(p)}
            >
              {p.slice(0, 18)}…
            </button>
          ))}
        </div>

        {!store.vla.active ? (
          <button
            type="button"
            className="btn primary block"
            disabled={!canSwitchToVla}
            onClick={() => handleSwitch("vla")}
          >
            {!store.policyLive || !store.vla.ready
              ? "等待 SONIC 与 VLA 预热就绪…"
              : harnessBlocking
                ? "请先放开保护绳再切换 VLA"
                : !isStanding
                  ? `请松杆站稳后再切换（当前 ${speedMag.toFixed(2)} m/s）`
                  : "切换 VLA 自主接管"}
          </button>
        ) : (
          <button
            type="button"
            className="btn block"
            style={{ borderColor: "#dc2626", color: "#b91c1c", fontWeight: 600 }}
            disabled={readOnly}
            onClick={() => handleSwitch("teleop")}
          >
            切回 SONIC 手柄遥操
          </button>
        )}

        <p className="prepare-note" style={{ margin: 0, fontSize: 11 }}>
          安全红线：VLA 运行中按住手柄 <b>RT + 推杆</b> 或拍 <b>Esc / 急停</b> 将立刻剥夺 VLA 控制权；若 VLA 超时 (&gt;500ms)，SONIC 自动原地站稳兜底。
        </p>

        {store.vla.lastError && (
          <div className="asset-error" style={{ fontSize: 11.5 }}>
            {store.vla.lastError}
          </div>
        )}
      </div>
    </section>
  );
}
