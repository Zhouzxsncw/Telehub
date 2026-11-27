"use client";

import type { SessionState } from "@/lib/contract/types";

const STEPS: { state: SessionState; label: string }[] = [
  { state: "requested", label: "创建会话" },
  { state: "queued", label: "排队" },
  { state: "allocating", label: "分配 B 沙盒" },
  { state: "preflight", label: "连接设备" },
  { state: "ready", label: "就绪" },
];

export default function RealProvisioning({
  state,
  reason,
  stationLabel,
  queuePosition,
  onRetry,
  onCancel,
}: {
  state: SessionState | "idle";
  reason?: string;
  stationLabel: string;
  queuePosition?: number;
  onRetry?: () => void;
  onCancel: () => void;
}) {
  const failed = state === "failed";
  const idx = Math.max(
    0,
    STEPS.findIndex((s) => s.state === state),
  );
  const pct = failed ? 100 : Math.min(100, ((idx + 0.5) / STEPS.length) * 100);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        {failed ? "环境准备失败" : "正在准备远程会话环境"}
        <span className="sp">由平台服务器 A (SSE) 推送进度</span>
      </div>

      <div className="panel-body">
        <div className="provision-head">
          <div>
            <b>{failed ? "准备失败" : `${STEPS[idx]?.label ?? state}…`}</b>
            <span>
              {stationLabel}
              {reason ? ` · ${reason}` : ""}
              {state === "queued" && queuePosition ? ` · 前方 ${queuePosition} 人` : ""}
            </span>
          </div>
        </div>

        <div className="progress" style={{ marginTop: 14 }}>
          <i
            style={{
              width: `${pct}%`,
              background: failed ? "var(--danger)" : undefined,
            }}
          />
        </div>

        <div className="prov-steps">
          {STEPS.map((step, i) => (
            <span
              key={step.state}
              className={`prov-step${i < idx ? " done" : i === idx && !failed ? " now" : ""}`}
            >
              <i>{i < idx ? "✓" : i + 1}</i>
              {step.label}
            </span>
          ))}
        </div>

        <div className="form-actions" style={{ border: 0, padding: 0, marginTop: 14 }}>
          {failed && onRetry && (
            <button type="button" className="btn primary" onClick={onRetry}>
              重试
            </button>
          )}
          <button type="button" className="btn" onClick={onCancel}>
            {failed ? "返回" : "取消会话"}
          </button>
        </div>
      </div>
    </section>
  );
}
