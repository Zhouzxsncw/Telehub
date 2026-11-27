"use client";

import { useState } from "react";

export default function RunActions({ status }: { status: string }) {
  const [takenOver, setTakenOver] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [terminated, setTerminated] = useState(false);

  if (terminated) {
    return (
      <span className="pill failed">
        <span className="dot" />
        已终止
      </span>
    );
  }

  if (confirming) {
    return (
      <>
        <button className="btn ghost" onClick={() => setConfirming(false)}>
          取消
        </button>
        <button
          className="btn danger"
          onClick={() => {
            setTerminated(true);
            setConfirming(false);
          }}
        >
          确认终止
        </button>
      </>
    );
  }

  return (
    <>
      <button
        className={takenOver ? "btn" : "btn ghost"}
        onClick={() => setTakenOver((v) => !v)}
      >
        {takenOver ? "已接管 · 遥操优先" : "接管遥操"}
      </button>
      <button
        className="btn danger"
        disabled={status === "done"}
        onClick={() => setConfirming(true)}
      >
        终止
      </button>
    </>
  );
}
