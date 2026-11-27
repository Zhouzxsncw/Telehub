"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { addCredits, useCredits } from "@/lib/wallet";

const PRESETS = [50, 100, 200, 500];

export default function WalletWidget({
  variant = "chip",
  label = "充值积分",
}: {
  variant?: "chip" | "button";
  label?: string;
}) {
  const credits = useCredits();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(100);

  const trigger =
    variant === "chip" ? (
      <button
        type="button"
        className="chip wallet-chip"
        title="1 元 = 1 积分"
        onClick={() => setOpen(true)}
      >
        <span className="dot" style={{ color: "var(--accent)" }} />
        积分 <b>{credits.toFixed(2)}</b>
        <span className="wallet-plus">＋</span>
      </button>
    ) : (
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        {label}
      </button>
    );

  return (
    <>
      {trigger}
      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="overlay">
            <div className="wallet-card">
              <h3>充值积分</h3>
              <p className="wallet-sub">
                1 元 = 1 积分。演示环境，充值只保存在当前浏览器。
              </p>
              <div className="wallet-balance">
                当前余额 <b>{credits.toFixed(2)}</b> 积分
              </div>
              <div className="wallet-presets">
                {PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={amount === preset ? "active" : ""}
                    onClick={() => setAmount(preset)}
                  >
                    +{preset}
                  </button>
                ))}
              </div>
              <label className="wallet-input">
                自定义
                <input
                  type="number"
                  min={1}
                  value={amount}
                  onChange={(e) => setAmount(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
                />
                积分
              </label>
              <div className="wallet-actions">
                <button type="button" className="btn ghost" onClick={() => setOpen(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    addCredits(amount);
                    setOpen(false);
                  }}
                >
                  确认充值 {amount} 积分
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}