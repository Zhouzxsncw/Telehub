"use client";

import { useEffect, useState } from "react";
import { FEATURES } from "@/lib/features";
import type { ComputePlan, RealRobot } from "@/lib/mock";

export type Lease = {
  server: ComputePlan;
  robot: RealRobot;
  image: string;
  rate: number;
  startedAt: number;
};

function fmt(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

export default function LeaseBanner({
  lease,
  onEnd,
}: {
  lease: Lease;
  onEnd: () => void;
}) {
  const [elapsed, setElapsed] = useState(0);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => {
      setElapsed(Math.max(0, (Date.now() - lease.startedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [lease.startedAt]);

  const cost = (lease.rate * elapsed) / 3600;

  return (
    <div className="lease-banner">
      <span className="dot live" />
      <div className="lease-main">
        <b>已租赁 {lease.robot.id}</b>
        <span>
          {lease.robot.model} · {lease.robot.scene} · {lease.robot.location}
        </span>
      </div>
      <div className="lease-fig">
        {FEATURES.billing ? (
          <>
            <span className="mono">{lease.rate} 积分/h</span>
            <span className="mono">
              已用 {fmt(elapsed)} · {cost.toFixed(2)} 积分
            </span>
          </>
        ) : (
          <span className="mono">已用 {fmt(elapsed)}</span>
        )}
      </div>
      {confirming ? (
        <div className="lease-actions">
          <button className="btn ghost" onClick={() => setConfirming(false)}>
            继续使用
          </button>
          <button className="btn danger" onClick={onEnd}>
            确认结束
          </button>
        </div>
      ) : (
        <button className="btn danger" onClick={() => setConfirming(true)}>
          结束租赁
        </button>
      )}
    </div>
  );
}