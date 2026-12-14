"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { inputSampler } from "@/lib/input/sampler";
import { resetEstop, triggerEstop } from "@/lib/teleop/estop";
import { teleop, useTeleop } from "@/lib/teleop/store";

const HOLD_MS = 1500;

function hopLabel(val: boolean | undefined) {
  if (val === true) return "✓";
  if (val === false) return "超时";
  return "等待中";
}

export default function EstopButton() {
  const store = useTeleop();
  const estop = store.estop;
  const [progress, setProgress] = useState(0);
  const raf = useRef<number | null>(null);
  const startedAt = useRef(0);

  const open =
    estop.state === "sending" ||
    estop.state === "latched" ||
    estop.state === "resetting" ||
    estop.state === "hardware_tripped";

  // Global Esc shortcut works from any page
  useEffect(() => {
    inputSampler.start();
    const unsub = inputSampler.onGlobalEstop(() => {
      void triggerEstop("keyboard");
    });
    return () => {
      unsub();
      inputSampler.stop();
    };
  }, []);

  const cancelHold = useCallback(() => {
    if (raf.current !== null) {
      cancelAnimationFrame(raf.current);
      raf.current = null;
    }
    setProgress(0);
  }, []);

  const tick = useCallback(() => {
    const p = Math.min(1, (performance.now() - startedAt.current) / HOLD_MS);
    setProgress(p);
    if (p >= 1) {
      cancelHold();
      void resetEstop();
      return;
    }
    raf.current = requestAnimationFrame(tick);
  }, [cancelHold]);

  useEffect(() => cancelHold, [cancelHold]);

  useEffect(() => {
    if (!open) return;
    const onUp = () => cancelHold();
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [open, cancelHold]);

  const backend = store.hello?.backend;

  return (
    <>
      <button
        className="estop"
        type="button"
        onClick={() => void triggerEstop("ui")}
        title="物理急停 (快捷键 Esc / 手柄 Select ⧉)"
      >
        {open ? "已急停" : "急 停"}
      </button>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="overlay">
            <div className="estop-card">
              <h3>
                {estop.state === "hardware_tripped" ? "硬件急停已触发" : "紧急停止已触发"}
              </h3>
              <p>
                指令流已切断，机器人已切换阻尼并锁存（latched）。确认现场安全后长按下方按钮请求服务端复位（或使用新
                session_id 重新建连）；复位后仍需重新按住 LB / Shift 使能。
              </p>

              <div className="estop-hops mono">
                <span>A {hopLabel(estop.hops?.a)}</span>
                <span>·</span>
                <span>B {hopLabel(estop.hops?.b)}</span>
                {backend === "real" && (
                  <>
                    <span>·</span>
                    <span>C {hopLabel(estop.hops?.c)}</span>
                  </>
                )}
              </div>

              {estop.resetError && (
                <p className="wallet-warn" style={{ marginBottom: 10 }}>
                  复位失败：{estop.resetError}
                </p>
              )}

              <button
                type="button"
                className="hold"
                disabled={estop.state === "resetting" || estop.state === "hardware_tripped"}
                onPointerDown={(e) => {
                  e.preventDefault();
                  if (estop.state === "resetting" || estop.state === "hardware_tripped") return;
                  startedAt.current = performance.now();
                  if (raf.current === null) tick();
                }}
              >
                {estop.state === "resetting"
                  ? "正在复位并重新建连…"
                  : estop.state === "hardware_tripped"
                    ? "请先解除现场硬件急停"
                    : "长按 1.5 秒复位并继续"}
                <span className="bar">
                  <i style={{ width: `${progress * 100}%` }} />
                </span>
              </button>

              {backend && backend !== "wasm" && (
                <button
                  type="button"
                  className="btn block"
                  style={{ marginTop: 8 }}
                  onClick={() => {
                    teleop.getTransport()?.close();
                    teleop.reset(true);
                  }}
                >
                  退出当前会话（使用新 session_id 重新建连）
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
