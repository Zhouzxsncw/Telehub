"use client";

import { useEffect, useRef, useState } from "react";
import { FEATURES } from "@/lib/features";
import type { ComputePlan, RealRobot } from "@/lib/mock";

export default function RealProvisioning({
  server,
  robot,
  imageTag,
  rate,
  onReady,
  onCancel,
}: {
  server: ComputePlan;
  robot: RealRobot;
  imageTag: string;
  rate: number;
  onReady: () => void;
  onCancel: () => void;
}) {
  const steps = [
    { label: "排队", ms: robot.queue ? 2200 : 600 },
    { label: "分配算力", ms: 1200 },
    { label: "拉取镜像", ms: 1800 },
    { label: "连接机器人", ms: 1400 },
    { label: "加载媒体面", ms: 1000 },
  ];
  const total = steps.reduce((sum, s) => sum + s.ms, 0);
  const [elapsed, setElapsed] = useState(0);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const doneRef = useRef(false);

  useEffect(() => {
    const start = performance.now();
    const timer = setInterval(() => {
      const value = Math.min(total, performance.now() - start);
      setElapsed(value);
      if (value >= total && !doneRef.current) {
        doneRef.current = true;
        clearInterval(timer);
        readyRef.current();
      }
    }, 100);
    return () => clearInterval(timer);
  }, [total]);

  let acc = 0;
  let current = 0;
  for (let i = 0; i < steps.length; i++) {
    acc += steps[i].ms;
    if (elapsed < acc) {
      current = i;
      break;
    }
    current = i + 1;
  }
  const pct = Math.min(100, (elapsed / total) * 100);
  const label = steps[Math.min(current, steps.length - 1)].label;

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        正在准备真机环境
        <span className="sp">{FEATURES.billing ? "积分从就绪开始计费" : "就绪后展示相机"}</span>
      </div>

      <div className="panel-body">
        <div className="provision-head">
          <div>
            <b>{label}…</b>
            <span>
              {robot.id} · {robot.scene}
              {FEATURES.computePlanPicker && ` · ${server.name}`}
              {FEATURES.runtimeImagePicker && ` · ${imageTag}`}
            </span>
          </div>
          {FEATURES.billing && (
            <div className="provision-rate">
              <span>费率</span>
              <b className="mono">{rate} 积分/h</b>
            </div>
          )}
        </div>

        <div className="progress" style={{ marginTop: 14 }}>
          <i style={{ width: `${pct}%` }} />
        </div>

        <div className="prov-steps">
          {steps.map((step, i) => (
            <span
              key={step.label}
              className={`prov-step${i < current ? " done" : i === current ? " now" : ""}`}
            >
              <i>{i < current ? "✓" : i + 1}</i>
              {step.label}
            </span>
          ))}
        </div>

        <p className="prepare-note" style={{ marginTop: 12 }}>
          排队位置会随释放自动前移。就绪后由 A 创建控制会话
          {FEATURES.billing ? "并开始按积分计费" : ""}，第一人称与全景相机会同时出现。
        </p>

        <div className="form-actions" style={{ border: 0, padding: 0, marginTop: 10 }}>
          <button type="button" className="btn" onClick={onCancel}>
            取消租赁
          </button>
        </div>
      </div>
    </section>
  );
}