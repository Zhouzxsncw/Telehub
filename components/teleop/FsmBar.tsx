"use client";

import { useState } from "react";
import { ERROR_TEXT, type ErrorCode } from "@/lib/contract/codes";
import type { LocoFsm } from "@/lib/contract/types";
import { teleop, useTeleop } from "@/lib/teleop/store";

const FSM_BUTTONS: { id: LocoFsm; label: string; keyHint: string; confirm?: boolean }[] = [
  { id: "damp", label: "阻尼", keyHint: "B / Z" },
  { id: "stand", label: "站立", keyHint: "A / X", confirm: true },
  { id: "walk", label: "行走", keyHint: "X / C" },
  { id: "sit", label: "坐下", keyHint: "—" },
];

export default function FsmBar({ readOnly = false }: { readOnly?: boolean }) {
  const store = useTeleop();
  const [busy, setBusy] = useState<LocoFsm | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<LocoFsm | null>(null);
  const [error, setError] = useState("");

  const current = store.state?.loco.fsm ?? "damp";
  const allowed = store.state?.loco.allowed ?? [];
  const estopped = store.estop.state !== "normal";
  const isReal = store.hello?.backend === "real";

  const sendFsm = async (target: LocoFsm) => {
    const transport = teleop.getTransport();
    if (!transport) return;
    setError("");
    setConfirmTarget(null);
    setBusy(target);
    try {
      const ack = await transport.requestFsm(target);
      if (!ack.ok) {
        const msg =
          ack.message || (ack.code && ERROR_TEXT[ack.code as ErrorCode]) || ack.code || "切换失败";
        setError(msg);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "请求超时");
    } finally {
      setBusy(null);
    }
  };

  const onClick = (btn: (typeof FSM_BUTTONS)[number]) => {
    if (readOnly || estopped || busy) return;
    if (btn.confirm && isReal) {
      setConfirmTarget(btn.id);
      return;
    }
    void sendFsm(btn.id);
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
        步态状态 (FSM)
        <span className="sp">
          <span className="mono" style={{ fontSize: 10, color: "var(--accent-strong)" }}>
            {current}
          </span>
        </span>
      </div>
      <div className="panel-body">
        <div className="fsm-grid">
          {FSM_BUTTONS.map((btn) => {
            const isCurrent = current === btn.id;
            const canClick =
              !readOnly && !estopped && !busy && (isCurrent || allowed.includes(btn.id));
            return (
              <button
                key={btn.id}
                type="button"
                className={`fsm-btn${isCurrent ? " active" : ""}`}
                disabled={!canClick}
                onClick={() => onClick(btn)}
              >
                <b>{busy === btn.id ? "切换中…" : btn.label}</b>
                <span className="mono">{btn.keyHint}</span>
              </button>
            );
          })}
        </div>

        {confirmTarget && (
          <div className="fsm-confirm">
            <p>确认机器人周围无人且站立空间安全？</p>
            <div className="fsm-confirm-actions">
              <button className="btn ghost" type="button" onClick={() => setConfirmTarget(null)}>
                取消
              </button>
              <button
                className="btn primary"
                type="button"
                onClick={() => void sendFsm(confirmTarget)}
              >
                确认站立
              </button>
            </div>
          </div>
        )}

        {error && <p className="wallet-warn" style={{ marginTop: 8 }}>{error}</p>}
      </div>
    </section>
  );
}
