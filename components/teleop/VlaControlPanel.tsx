"use client";

import { useState } from "react";
import { teleop, useTeleop } from "@/lib/teleop/store";

const PRESET_PROMPTS = [
  "pick up the red cup on the table",
  "grasp the bottle and place it on the tray",
  "wave right hand and hold steady",
];

type DevSlotMap = Record<string, { name?: string; prompt?: string; model_dir?: string }>;

export default function VlaControlPanel({
  readOnly = false,
  devSlots,
}: {
  readOnly?: boolean;
  devSlots?: DevSlotMap | null;
}) {
  const store = useTeleop();
  const [prompt, setPrompt] = useState(store.vla.prompt || PRESET_PROMPTS[0]);
  const [activeDevSlot, setActiveDevSlot] = useState<1 | 2 | 3>(3);
  const isDevLive = Boolean(devSlots && Object.keys(devSlots).length > 0);

  if (!store.vla.attached) {
    return (
      <section className="panel">
        <div className="panel-head">
          <span>VLA 自主抓取热切换</span>
          <span className="pill purple">未挂载 VLA</span>
        </div>
        <div className="panel-body">
          <p className="prepare-note" style={{ margin: 0 }}>
            启动会话前挂载已验签 VLA 策略包后可热切换。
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

  const handleDevSlot = (slot: 1 | 2 | 3) => {
    const transport = teleop.getTransport();
    if (!transport?.sendDevSlot) return;
    setActiveDevSlot(slot);
    transport.sendDevSlot(slot);
  };

  const handleDevAction = (action: "hold" | "carry" | "stow" | "sim_reset") => {
    const transport = teleop.getTransport();
    if (!transport?.sendDevAction) return;
    if (action === "hold" || action === "stow" || action === "sim_reset") {
      setActiveDevSlot(3);
    }
    transport.sendDevAction(action);
  };

  const canEngageDevSlot =
    !readOnly && store.policyLive && !harnessBlocking && !estopBlocking;

  if (isDevLive) {
    const slot1 = devSlots?.["1"];
    const slot2 = devSlots?.["2"];
    return (
      <section className="panel">
        <div className="panel-head">
          <span>VLA 调度 (3pkg 完整流程)</span>
          <span className={`pill ${store.vla.active ? "info" : store.policyLive ? "ok" : "warn"}`}>
            <span className="dot" />
            {store.vla.active
              ? `VLA 槽位 ${activeDevSlot} 运行中`
              : store.policyLive
                ? "SONIC 遥操 / 持物待命"
                : "预热中…"}
          </span>
        </div>

        <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
            挂载策略：{store.vla.policyName}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            <button
              type="button"
              className={`btn ${store.vla.active && activeDevSlot === 1 ? "primary" : ""}`}
              disabled={!canEngageDevSlot}
              onClick={() => handleDevSlot(1)}
              title="手柄 LB+← 或键盘 Alt+1"
            >
              [1] 抓取 ({slot1?.name ?? "pick"})
            </button>
            {slot2 && (
              <button
                type="button"
                className={`btn ${store.vla.active && activeDevSlot === 2 ? "primary" : ""}`}
                disabled={!canEngageDevSlot}
                onClick={() => handleDevSlot(2)}
                title="手柄 LB+→ 或键盘 Alt+2"
              >
                [2] 放置 ({slot2.name ?? "place"})
              </button>
            )}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            <button
              type="button"
              className="btn"
              disabled={readOnly || !store.policyLive || estopBlocking}
              onClick={() => handleDevAction("hold")}
              title="手柄 B 或键盘 Backspace：原位冻臂保握持并恢复走路"
            >
              原位锁定 (B)
            </button>
            <button
              type="button"
              className="btn"
              disabled={readOnly || !store.policyLive || estopBlocking}
              onClick={() => handleDevAction("carry")}
              title="手柄 LB+A 或键盘 Shift+Space：HOLD 态平滑抬至搬运姿"
            >
              搬运姿 (LB+A)
            </button>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: store.route === "sim" ? "1fr 1fr" : "1fr", gap: 6 }}>
            <button
              type="button"
              className="btn"
              disabled={readOnly || !store.policyLive || estopBlocking}
              onClick={() => handleDevAction("stow")}
              title="手柄 LB+RB+A 或键盘 Shift+Ctrl+Space：平滑张手收臂回 TELEOP"
            >
              张手收臂 (LB+RB+A)
            </button>
            {store.route === "sim" && (
              <button
                type="button"
                className="btn"
                disabled={readOnly || estopBlocking}
                onClick={() => handleDevAction("sim_reset")}
                title="手柄 LB+RB+Start 或键盘 Shift+Ctrl+Enter：三方联动归位（含巧克力盒）"
              >
                联动归位 (LB+RB+Start)
              </button>
            )}
          </div>

          <p className="prepare-note" style={{ margin: 0, fontSize: 11, lineHeight: 1.45 }}>
            <b>3pkg 键位：</b><code>LB</code>/<code>Shift</code> 死人开关 · <code>LB+←/→</code> 抓/放 · <code>B</code> 原位锁定持物 · <code>LB+A</code> 抬搬运姿 · <code>LB+RB+A</code> 张手复位 · <code>LB+RB+Start</code> 联动归位。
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
          安全红线：VLA 运行中按 <b>B</b> 原位锁定持物，按住手柄 <b>LB + 推杆</b> 或拍 <b>Select (⧉) / Esc</b> 将立刻接管或急停；若 VLA 超时 (&gt;500ms)，SONIC 自动原地站稳兜底。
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
