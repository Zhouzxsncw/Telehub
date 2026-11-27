"use client";

import { useState } from "react";
import { TELEOP_SESSION } from "@/lib/mock";

export default function SessionPanel({
  active = true,
  device,
}: {
  active?: boolean;
  device?: string;
}) {
  const [released, setReleased] = useState(false);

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
          <span>设备</span>
          <b className="mono">{device ?? TELEOP_SESSION.device}</b>
          <span>令牌</span>
          <b
            className="mono"
            style={{ color: active ? "var(--warn)" : "var(--muted)" }}
          >
            {active ? TELEOP_SESSION.tokenLeft : "—"}
          </b>
          <span>录制</span>
          <b className="mono">{active ? TELEOP_SESSION.recording : "—"}</b>
        </div>

        {!active ? (
          <button className="btn block" style={{ marginTop: 10 }} disabled>
            未创建会话
          </button>
        ) : (
          <>
            {released && (
              <div className="state-pill pending">
                <span className="dot" />
                已释放控制权
                <small>只读</small>
              </div>
            )}
            <button
              className={released ? "btn primary block" : "btn block"}
              style={{ marginTop: 10 }}
              onClick={() => setReleased((v) => !v)}
            >
              {released ? "重新申请控制权" : "释放控制权"}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
