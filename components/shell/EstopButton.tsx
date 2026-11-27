"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const HOLD_MS = 1500;

export default function EstopButton() {
  const [latched, setLatched] = useState(false);
  const [progress, setProgress] = useState(0);
  const raf = useRef<number | null>(null);
  const startedAt = useRef(0);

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
      setLatched(false);
      cancelHold();
      return;
    }
    raf.current = requestAnimationFrame(tick);
  }, [cancelHold]);

  useEffect(() => cancelHold, [cancelHold]);

  useEffect(() => {
    if (!latched) return;
    const onUp = () => cancelHold();
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [latched, cancelHold]);

  return (
    <>
      <button className="estop" onClick={() => setLatched(true)}>
        {latched ? "已急停" : "急 停"}
      </button>

      {latched &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="overlay">
            <div className="estop-card">
              <h3>紧急停止已触发</h3>
              <p>
                指令流已切断，设备保持姿态锁定。确认现场安全后长按下方按钮复位；复位不会自动恢复遥操，仍需重新按住 LB 使能。
              </p>
              <button
                className="hold"
                onPointerDown={(e) => {
                  e.preventDefault();
                  startedAt.current = performance.now();
                  if (raf.current === null) tick();
                }}
              >
                长按 1.5 秒复位
                <span className="bar">
                  <i style={{ width: `${progress * 100}%` }} />
                </span>
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
