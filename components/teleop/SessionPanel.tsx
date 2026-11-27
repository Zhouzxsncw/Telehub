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

  const toggleControl = () => {
    const t = teleop.getTransport();
    if (!t || readOnly) return;
    if (store.control.you) t.releaseControl();
    else t.requestControl();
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
          <span>会话</span>
          <b className="mono">{store.session.id ?? "—"}</b>
          <span>工位 / 模型</span>
          <b className="mono">{store.session.stationId ?? store.hello?.model ?? "—"}</b>
          <span>状态</span>
          <b className="mono">{store.session.state}</b>
          <span>已用时长</span>
          <b className="mono">{startedAt ? fmt(elapsed) : "—"}</b>
          <span>控制权</span>
          <b>{store.control.you ? "已持有" : store.control.holder ?? "未持有"}</b>
        </div>

        {active && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}>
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
                      onEnd();
                    }}
                  >
                    确认结束
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn danger block"
                  onClick={() => setConfirmEnd(true)}
                >
                  结束会话
                </button>
              ))}
          </div>
        )}
      </div>
    </section>
  );
}
