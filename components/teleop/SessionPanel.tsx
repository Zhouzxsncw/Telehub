"use client";

import { useEffect, useState } from "react";
import { teleop, useTeleop } from "@/lib/teleop/store";

function fmt(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function SessionPanel({
  readOnly = false,
  onEnd,
}: {
  readOnly?: boolean;
  onEnd?: () => void;
}) {
  const store = useTeleop();
  const [elapsed, setElapsed] = useState(0);
  const [confirmEnd, setConfirmEnd] = useState(false);

  const startedAt = store.stats.startedAt;
  useEffect(() => {
    if (!startedAt) {
      setElapsed(0);
      return;
    }
    const tick = () => setElapsed(Math.max(0, (Date.now() - startedAt) / 1000));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  const active = store.session.state !== "idle" && store.session.state !== "ended";
  const backend = store.hello?.backend;
  const canResetSim = (backend === "sim" || backend === "wasm") && !readOnly;
  const isCloudSim = backend === "sim";
  const harnessEnabled = store.harness.enabled;

  const toggleHarness = () => {
    const t = teleop.getTransport();
    if (!t || readOnly || !isCloudSim) return;
    t.setHarness?.(!(harnessEnabled ?? true));
  };

  const toggleControl = () => {
    const t = teleop.getTransport();
    if (!t || readOnly) return;
    if (store.control.you) t.releaseControl();
    else t.requestControl();
  };

  const resetSim = () => {
    const t = teleop.getTransport();
    if (!t || readOnly) return;
    t.resetSim?.();
  };

  const confirmRamp = () => {
    const t = teleop.getTransport();
    if (!t || readOnly) return;
    t.rampConfirm?.();
  };

  const resetBridgeEstop = () => {
    const t = teleop.getTransport();
    if (!t || readOnly) return;
    void t.resetEstop();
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
        会话
      </div>
      <div className="panel-body">
        <div className="kv">
          <span>会话 ID</span>
          <b className="mono">{store.session.id ?? "—"}</b>
          <span>模式 / 策略</span>
          <b className="mono">
            {store.hello?.mode ?? "teleop"} · {store.profile} · {store.policyLive ? "live" : store.phase ?? "预热中"}
          </b>
          <span>状态</span>
          <b className="mono">{store.session.state}</b>
          <span>已用时长</span>
          <b className="mono">{startedAt ? fmt(elapsed) : "—"}</b>
          <span>控制权</span>
          <b>{store.control.you ? "已持有" : store.control.holder ?? "未持有"}</b>
          {isCloudSim && (
            <>
              <span>仿真挂绳</span>
              <b className={harnessEnabled ? "pick-warn" : "pick-ok"}>
                {harnessEnabled === null
                  ? "未知"
                  : harnessEnabled
                    ? "挂住（吊在原地）"
                    : "已放绳（可行走）"}
                {store.harness.pelvisZ != null ? ` · z=${store.harness.pelvisZ.toFixed(2)}m` : ""}
              </b>
            </>
          )}
        </div>

        {active && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}>
            {store.needEstopReset && !readOnly && (
              <button
                type="button"
                className="btn danger block"
                onClick={resetBridgeEstop}
              >
                人工复位桥急停 (reset_estop)
              </button>
            )}
            {store.waitConfirm && !readOnly && (
              <button
                type="button"
                className="btn primary block"
                onClick={confirmRamp}
              >
                现场确认无误 · 进入 RL (ramp_confirm)
              </button>
            )}
            {isCloudSim && !readOnly && (
              <button
                type="button"
                className={harnessEnabled !== false ? "btn primary block" : "btn block"}
                disabled={!store.policyLive || store.estop.state !== "normal"}
                onClick={toggleHarness}
              >
                {harnessEnabled !== false ? "放绳（允许自由行走）" : "挂绳（原地吊住）"}
              </button>
            )}
            {canResetSim && (
              <button type="button" className="btn block" onClick={resetSim}>
                复位仿真位姿 (reset)
              </button>
            )}

            <button
              type="button"
              className={store.control.you ? "btn block" : "btn primary block"}
              disabled={readOnly}
              onClick={toggleControl}
            >
              {readOnly
                ? "只读角色 (viewer)"
                : store.control.you
                  ? "释放控制权"
                  : "申请控制权"}
            </button>

            {onEnd &&
              (confirmEnd ? (
                <div className="lease-actions">
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ flex: 1 }}
                    onClick={() => setConfirmEnd(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn danger"
                    style={{ flex: 1 }}
                    onClick={() => {
                      setConfirmEnd(false);
                      teleop.getTransport()?.gracefulStop?.();
                      onEnd();
                    }}
                  >
                    确认正常结束
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn danger block"
                  onClick={() => setConfirmEnd(true)}
                >
                  正常结束会话 (Start / stop)
                </button>
              ))}
          </div>
        )}
      </div>
    </section>
  );
}
