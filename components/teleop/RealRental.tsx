"use client";

import type { Station } from "@/lib/contract/types";

import { browserId } from "@/lib/api/browserId";

function stationStatus(st: Station) {
  if (st.status === "maintenance" || st.status === "offline") return st.readiness?.error || "工位暂不可用";
  if (st.allocation?.holder && st.allocation.holder !== browserId()) return `工位已由其他浏览器分配（${st.allocation.holder}）`;
  if (st.readiness?.activeBackend) return `仍有 ${st.readiness.activeBackend} 会话，请先正常结束`;
  if (st.readiness && !st.readiness.ready) return st.readiness.error || "等待执行端就绪";
  if (st.allocation?.holder === browserId()) return "本浏览器已分配工位";
  return st.status === "idle" ? "空闲" : "工位占用中";
}

export default function RealRental({
  stations,
  loading,
  error,
  stationId,
  agreed,
  busy,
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
  onSelect: (id: string) => void;
  onAgree: (v: boolean) => void;
  onStart: () => void;
  onRefresh: () => void;
}) {
  const selected = stations.find((s) => s.id === stationId) ?? stations[0];
  const ready = Boolean(selected && agreed && !busy && selected.allocation?.holder === browserId() && selected.allocation.simVerified && selected.readiness?.ready && !selected.readiness.activeBackend);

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
            {error || "未能获取到工位列表，请确认平台服务器 A（或 npm run mock）已启动。"}
          </p>
        ) : (
          <div className="rental-grid" style={{ "--rental-cols": 1 } as React.CSSProperties}>
            <div className="rental-col">
              <p className="section-label">1 · 工位（机器人 + 场景 + 全景 + 边缘一并互斥）</p>
              <div className="pick-stack">
                {stations.map((st) => (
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
                      <em className={st.status === "idle" ? "pick-ok" : "pick-warn"}>
                        {stationStatus(st)}
                      </em>
                    </span>
                  </button>
                ))}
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
                  <b className={selected.status === "idle" ? "pick-ok" : "pick-warn"}>
                    {stationStatus(selected)}
                  </b>
                  <span>互斥资源</span>
                  <b>机器人 · 场景 · 全景 · B 节点</b>
                </div>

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
                >
                  {busy ? "申请租约中…" : "申请工位并启动"}
                </button>
              </aside>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
