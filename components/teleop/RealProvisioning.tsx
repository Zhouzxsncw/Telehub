"use client";

import type { SessionState } from "@/lib/contract/types";

const STEPS: { state: SessionState; label: string }[] = [
  { state: "requested", label: "创建会话" },
  { state: "allocating", label: "分配 B 沙盒" },
  { state: "starting", label: "策略预热 (TRT)" },
  { state: "preflight", label: "连接设备" },
  { state: "ready", label: "就绪 (policy_live)" },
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
        <span className="sp">心跳 5 Hz 持续保活中</span>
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

        <p className="prepare-note" style={{ marginTop: 12 }}>
          首次启动可能需要构建 TensorRT 引擎（耗时数秒至数分钟），期间控制通道已持续发送 5 Hz
          heartbeat 保活，待收到 policy_live 后即可遥操与挥手。
        </p>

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
