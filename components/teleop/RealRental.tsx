"use client";

import type { Station } from "@/lib/contract/types";

function stationStatus(st: Station): { text: string; ok: boolean } {
  if (st.readiness && !st.readiness.bOnline) {
    return { text: st.readiness.error || "边缘节点 B 离线", ok: false };
  }
  if (st.opsStatus === "PENDING_RESET") {
    return { text: "等待现场管理员复位 (PENDING_RESET)", ok: false };
  }
  if (st.opsStatus === "CHARGING" || st.opsStatus === "OFFLINE") {
    return { text: `工位维护中 (${st.opsStatus})`, ok: false };
  }
  if (st.readiness?.activeBackend) {
    return { text: `B 端仍有 ${st.readiness.activeBackend} 会话运行中`, ok: false };
  }
  if (st.allocation?.holder) {
    return { text: `已分配给 ${st.allocation.holder}`, ok: true };
  }
  if (st.readiness?.latched) {
    return { text: "B 端急停锁存中（启动新会话可解锁/复位）", ok: true };
  }
  return st.status === "idle"
    ? { text: "空闲 · 可预约真机", ok: true }
    : { text: st.readiness?.error || "就绪", ok: true };
}

export default function RealRental({
  stations,
  loading,
  error,
  stationId,
  agreed,
  busy,
  simVerified,
  onSelect,
  onAgree,
  onStart,
  onRefresh,
}: {
  stations: Station[];
  loading: boolean;
  error: string;
  stationId: string;
  agreed: boolean;
  busy: boolean;
  simVerified?: boolean;
  onSelect: (id: string) => void;
  onAgree: (v: boolean) => void;
  onStart: () => void;
  onRefresh: () => void;
}) {
  const selected = stations.find((s) => s.id === stationId) ?? stations[0];
  const effectiveSimVerified = Boolean(simVerified || selected?.allocation?.simVerified);

  let blockReason = "";
  if (!selected) {
    blockReason = "未找到物理工位";
  } else if (selected.readiness && !selected.readiness.bOnline) {
    blockReason = selected.readiness.error || "边缘节点 B 离线";
  } else if (
    selected.opsStatus &&
    selected.opsStatus !== "READY" &&
    selected.opsStatus !== "IN_USE"
  ) {
    blockReason = `工位处于运维状态 ${selected.opsStatus}，需管理员在工位调度台置为 READY`;
  } else if (selected.readiness?.activeBackend) {
    blockReason = `B 端仍有活跃 ${selected.readiness.activeBackend} 会话，请先正常结束`;
  } else if (!effectiveSimVerified) {
    blockReason = "尚未通过云仿真 Sim-First 验收";
  } else if (!agreed) {
    blockReason = "请先勾选下方安全条款";
  }

  const ready = Boolean(!busy && !blockReason);

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        选择真机工位
        <span className="sp">
          <button type="button" className="btn ghost" style={{ height: 22 }} onClick={onRefresh}>
            刷新工位
          </button>
        </span>
      </div>

      <div className="panel-body">
        {loading ? (
          <p className="prepare-note">正在从平台服务器 A 获取工位列表…</p>
        ) : stations.length === 0 ? (
          <p className="wallet-warn">
            {error || "未能获取到工位列表，请确认平台服务器 A 已启动。"}
          </p>
        ) : (
          <div className="rental-grid" style={{ "--rental-cols": 1 } as React.CSSProperties}>
            <div className="rental-col">
              <p className="section-label">1 · 工位（机器人 + 场景 + 全景 + 边缘一并 1:1 排他互斥）</p>
              <div className="pick-stack">
                {stations.map((st) => {
                  const stInfo = stationStatus(st);
                  return (
                    <button
                      key={st.id}
                      type="button"
                      className={`pick-card${st.id === selected?.id ? " active" : ""}`}
                      onClick={() => onSelect(st.id)}
                    >
                      <b>
                        {st.id} · {st.scene}
                      </b>
                      <span>
                        {st.robotModel} · {st.location} · 电量{" "}
                        {st.robot.battery != null ? `${Math.round(st.robot.battery * 100)}%` : "—"} ·
                        FSM {st.robot.fsm ?? "—"}
                      </span>
                      <span>
                        <em className={stInfo.ok ? "pick-ok" : "pick-warn"}>{stInfo.text}</em>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {selected && (
              <aside className="rental-summary">
                <p className="section-label">租约确认</p>
                <div className="kv">
                  <span>工位</span>
                  <b className="mono">{selected.id}</b>
                  <span>场景</span>
                  <b>{selected.scene}</b>
                  <span>位置</span>
                  <b>{selected.location}</b>
                  <span>状态</span>
                  <b className={stationStatus(selected).ok ? "pick-ok" : "pick-warn"}>
                    {stationStatus(selected).text}
                  </b>
                  <span>Sim-First 资格</span>
                  <b className={effectiveSimVerified ? "pick-ok" : "pick-warn"}>
                    {effectiveSimVerified ? "✓ 已通过云仿真验收" : "未通过"}
                  </b>
                  <span>互斥资源</span>
                  <b>机器人 · 场景 · 全景 · B 节点</b>
                </div>

                {selected.readiness?.latched && (
                  <p
                    className="prepare-note"
                    style={{
                      margin: "8px 0 0",
                      padding: "8px 10px",
                      borderRadius: 8,
                      background: "var(--warn-soft)",
                      border: "1px solid var(--warn-line)",
                      color: "var(--warn)",
                      fontSize: 12,
                    }}
                  >
                    提示：B 端上次会话残留急停锁存（latched）。点击启动后将以新会话 ID 连接，进入控制界面后如提示桥急停请点击「复位急停 (reset_estop)」。
                  </p>
                )}

                {error && <p className="wallet-warn">{error}</p>}

                <label className="agree">
                  <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => onAgree(e.target.checked)}
                  />
                  已阅读安全条款：软急停为 best-effort，不替代硬件急停；操作前将通过全景确认现场安全。
                </label>

                <button
                  type="button"
                  className="btn primary"
                  onClick={onStart}
                  disabled={!ready}
                  title={blockReason || undefined}
                >
                  {busy ? "申请租约中…" : "申请工位并启动"}
                </button>
                {blockReason && !busy && (
                  <p className="prepare-note" style={{ margin: "6px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
                    当前不可启动：{blockReason}
                  </p>
                )}
              </aside>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
