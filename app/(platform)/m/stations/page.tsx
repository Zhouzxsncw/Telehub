"use client";

import StationPanorama from "@/components/teleop/StationPanorama";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { getClientRole, getClientUsername } from "@/lib/api/client";
import { stationsApi, type StationRestartTarget } from "@/lib/api/stations";
import type { SimPoolSummary, Station, StationOpsStatus } from "@/lib/contract/types";

type WatchdogStatus = {
  reachable: boolean; healthy?: boolean; triggered?: boolean; estop?: boolean;
  checkedAt: number; aHeartbeatAgeMs?: number;
};

function WatchdogPanel() {
  const [status, setStatus] = useState<WatchdogStatus | null>(null);
  const [failures, setFailures] = useState(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let active: AbortController | null = null;
    const poll = async () => {
      active = new AbortController();
      const deadline = setTimeout(() => active?.abort(), 1800);
      try {
        const response = await fetch("/api/watchdog-b", { cache: "no-store", signal: active.signal });
        if (!response.ok) throw new Error("query failed");
        const value = await response.json() as WatchdogStatus;
        if (typeof value.reachable !== "boolean" || typeof value.checkedAt !== "number") throw new Error("invalid status");
        if (!disposed) {
          setStatus(value);
          setFailures(n => value.reachable ? 0 : n + 1);
        }
      } catch {
        if (!disposed) { setStatus(null); setFailures(n => n + 1); }
      } finally {
        clearTimeout(deadline);
        if (!disposed) timer = setTimeout(poll, 2000);
      }
    };
    void poll();
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => { disposed = true; clearTimeout(timer); clearInterval(clock); active?.abort(); };
  }, []);
  const stale = !!status && now - status.checkedAt > 6000;
  const online = status?.reachable && !stale;
  const label = stale ? "已过期" : online
    ? (status.healthy ? "正常" : "异常")
    : failures >= 3 ? "离线" : failures ? "不可达" : "查询中…";
  const pillClass = stale
    ? "warn"
    : online
      ? (status.healthy ? "ok" : "warn")
      : failures >= 3
        ? "danger"
        : failures
          ? "warn"
          : "purple";
  const ageMs = online ? status.aHeartbeatAgeMs : undefined;
  const ageColor =
    ageMs == null ? "var(--muted)" : ageMs <= 100 ? "#15803d" : ageMs <= 300 ? "#b45309" : "#b91c1c";
  const checkedStr = status ? new Date(status.checkedAt).toLocaleTimeString("zh-CN", { hour12: false }) : "—";
  return (
    <div
      role="status"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        padding: "3px 10px",
        borderRadius: 999,
        border: "1px solid var(--line)",
        background: "#fff",
        fontSize: 11.5,
        color: "var(--text-2)",
        whiteSpace: "nowrap",
      }}
    >
      <span className={`pill ${pillClass}`} style={{ height: 20, fontSize: 10.5 }}>
        <span className="dot" />
        Watchdog {label}
      </span>
      <span className="mono" style={{ fontSize: 11 }}>
        最后检查 {checkedStr}
      </span>
      <span className="mono" style={{ fontSize: 11, color: ageColor, fontWeight: 500 }}>
        · 心跳年龄 {ageMs != null ? `${ageMs} ms` : "—"}
      </span>
    </div>
  );
}

function fmtTime(unixSec?: number | null): string {
  if (!unixSec) return "—";
  const d = new Date(unixSec * 1000);
  return d.toLocaleTimeString("zh-CN", { hour12: false });
}

export default function StationsPage() {
  const router = useRouter();
  const [stations, setStations] = useState<Station[]>([]);
  const [simPool, setSimPool] = useState<SimPoolSummary | null>(null);
  const [currentUser, setCurrentUser] = useState<string | null>(null);
  const [currentRole, setCurrentRole] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [restartingId, setRestartingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");

  useEffect(() => {
    setCurrentUser(getClientUsername());
    setCurrentRole(getClientRole());
  }, []);

  const load = useCallback((refresh = false) => {
    setLoading(true);
    setError("");
    stationsApi
      .listWithPool(refresh)
      .then(({ items, simPool: pool }) => {
        setStations(items);
        setSimPool(pool);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "无法连接到平台服务器 A"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load(false);
  }, [load]);

  const replaceStation = (updated: Station) => {
    setStations((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const onProbe = async (stationId: string) => {
    setActionError("");
    setActionNotice("");
    setProbingId(stationId);
    try {
      const updated = await stationsApi.probe(stationId);
      replaceStation(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "探测 B 端就绪状态失败");
    } finally {
      setProbingId(null);
    }
  };

  const onRestartSim = async (stationId: string, target: StationRestartTarget = "sim_all") => {
    if (!window.confirm("确认向 B 端发送「启动 / 重置仿真服务」指令？（仅操作 B 端仿真栈与业务服务，不涉及真机）")) {
      return;
    }
    setActionError("");
    setActionNotice("");
    setRestartingId(stationId);
    try {
      const res = await stationsApi.restart(stationId, target);
      replaceStation(res.station);
      setActionNotice(res.detail || "B 端仿真服务已重启并重新探测完成");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "重启 B 端仿真服务失败");
    } finally {
      setRestartingId(null);
    }
  };

  const onAllocateAndSim = async (stationId: string) => {
    setActionError("");
    setBusyId(stationId);
    try {
      const updated = await stationsApi.allocate(stationId);
      replaceStation(updated);
      router.push(`/m/workspace?route=sim&station=${encodeURIComponent(stationId)}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "工位分配失败");
    } finally {
      setBusyId(null);
    }
  };

  const onRelease = async (stationId: string) => {
    setActionError("");
    setBusyId(stationId);
    try {
      const updated = await stationsApi.release(stationId);
      replaceStation(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "释放工位失败");
    } finally {
      setBusyId(null);
    }
  };

  const onSetOpsStatus = async (stationId: string, opsStatus: StationOpsStatus) => {
    setActionError("");
    setActionNotice("");
    setBusyId(stationId);
    try {
      const { station: updated, detail } = await stationsApi.setOpsStatus(stationId, opsStatus);
      replaceStation(updated);
      setActionNotice(detail || `工位 ${stationId} 运维状态已更新为 ${opsStatus}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "更新运维状态失败");
    } finally {
      setBusyId(null);
    }
  };

  const onResetRealEstop = async (stationId: string) => {
    setActionError("");
    setActionNotice("");
    setBusyId(stationId);
    try {
      const { station: updated, detail } = await stationsApi.resetEstop(stationId);
      replaceStation(updated);
      setActionNotice(`✅ ${detail}（工位 ${stationId} 已恢复 READY，可直接重新进入真机）`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "复位真机急停失败");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>工位调度台</h1>
        <WatchdogPanel />
        <div className="sp">
          <button type="button" className="btn" onClick={() => load(true)} disabled={loading}>
            刷新全部
          </button>
          <Link className="btn primary" href="/m/workspace">
            进入云端实验室
          </Link>
        </div>
      </div>

      {actionNotice && (
        <div className="asset-busy" style={{ marginBottom: 12, borderColor: "#86efac", background: "#ecfdf5", color: "#15803d" }}>
          {actionNotice}
        </div>
      )}

      {actionError && (
        <div className="asset-error" style={{ marginBottom: 12 }}>
          {actionError}
        </div>
      )}

      {simPool && (
        <div className="panel" style={{ marginBottom: 14 }}>
          <div className="panel-head">
            <span>云仿真多并发算力池（Sim Pool · 不占用物理工位锁）</span>
            <span className="sp" style={{ display: "inline-flex", gap: 8 }}>
              <span className="pill ok">
                <span className="dot" />
                轻量档 {simPool.light_active}/{simPool.light_max}
              </span>
              <span className="pill info">
                <span className="dot" />
                重型 VLA 档 {simPool.heavy_active}/{simPool.heavy_max}
              </span>
            </span>
          </div>
          <div className="panel-body" style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
            <span className="mono" style={{ fontSize: 12, color: "var(--muted)" }}>
              节点 {simPool.edge_b_host}
            </span>
            {simPool.sessions.length === 0 ? (
              <span style={{ fontSize: 12.5, color: "var(--muted)" }}>
                当前无活跃云仿真实例；即使真机工位被他人占用，其他用户仍可并发申请云仿真。
              </span>
            ) : (
              simPool.sessions.map((s) => (
                <span key={s.session_id} className="chip">
                  <span className="dot" />
                  {s.username} · {s.tier} · {s.status} ({s.session_id})
                </span>
              ))
            )}
          </div>
        </div>
      )}

      {loading ? (
        <p className="prepare-note">正在探测 B 端服务与工位状态…</p>
      ) : error ? (
        <p className="wallet-warn">{error}</p>
      ) : (
        <div className="route-grid">
          {stations.map((st) => {
            const r = st.readiness;
            const alloc = st.allocation;
            const isMine = Boolean(currentUser && alloc?.holder === currentUser);
            const isAdmin = currentRole === "admin";
            const isOccupiedByOther = Boolean(alloc?.holder && alloc.holder !== currentUser);
            const isReady = Boolean(r?.ready);
            const simVerified = Boolean(alloc?.simVerified);
            const isProbing = probingId === st.id;
            const isRestarting = restartingId === st.id;
            const isBusy = busyId === st.id || isRestarting;

            let badgeClass = "purple";
            let badgeText = "未就绪";
            if (!r?.bOnline) {
              badgeClass = "danger";
              badgeText = "B 端离线";
            } else if (r.latched) {
              badgeClass = "danger";
              badgeText = "急停锁存";
            } else if (isMine) {
              badgeClass = simVerified ? "ok" : "info";
              badgeText = simVerified ? "已分配 · 可测真机" : "已分配 · 待仿真验收";
            } else if (isOccupiedByOther) {
              badgeClass = "warn";
              badgeText = `已被 ${alloc?.holder} 占用`;
            } else if (isReady) {
              badgeClass = "ok";
              badgeText = "已就绪 · 仿真栈正常";
            }

            return (
              <div className="panel" key={st.id}>
                <div className="panel-head">
                  <span className="mono">{st.id}</span>
                  <span className="sp" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span className={`pill ${badgeClass}`}>
                      <span className="dot" />
                      {badgeText}
                    </span>
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                      disabled={isProbing || isBusy}
                      onClick={() => void onProbe(st.id)}
                    >
                      {isProbing ? "检测中…" : "检查就绪"}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                      disabled={isProbing || isBusy || r?.activeBackend === "real"}
                      title="拉起/重置 B 端仿真栈与 :8765 业务服务（清理残留占用与仿真锁存，不涉及真机）"
                      onClick={() => void onRestartSim(st.id, "sim_all")}
                    >
                      {isRestarting ? "重启中…" : "启动/重置仿真"}
                    </button>
                  </span>
                </div>

                <div className="panel-body">
                  <div style={{ position: "relative", aspectRatio: "4 / 3", maxWidth: 480, background: "#111" }}>
                    <StationPanorama stationId={st.id} whepUrl={st.panorama.whepUrl} />
                  </div>
                  <div className="kv">
                    <span>场景 / 位置</span>
                    <b>
                      {st.scene} · {st.location}
                    </b>
                    <span>机器人</span>
                    <b>{st.robotModel}</b>
                    <span>B 端服务</span>
                    <b className={r?.bOnline ? "pick-ok" : "pick-warn"}>
                      {r?.bOnline ? "在线" : "离线"}
                      {r?.checkedAt ? `（${fmtTime(r.checkedAt)}）` : ""}
                    </b>
                    <span>仿真栈 / 挂绳</span>
                    <b className={r?.simStackReady ? "pick-ok" : "pick-warn"}>
                      {r?.latched
                        ? "急停锁存"
                        : r?.simStackReady
                          ? `就绪${r.harnessEnabled === true ? " · 挂住" : r.harnessEnabled === false ? " · 已放绳" : ""}`
                          : "未就绪"}
                    </b>
                    <span>真机桥接 / 动作</span>
                    <b className="mono" style={{ fontSize: 11 }}>
                      {r?.bridgeHost || st.host || "—"} · {r?.availableClips?.length ?? 0} clips
                    </b>
                    <span>运维状态 (ops)</span>
                    <b className="mono">{st.opsStatus ?? "READY"}</b>
                    <span>工位归属</span>
                    <b className="mono">
                      {isMine
                        ? `${currentUser}（当前登录 · 30min 空闲释放）`
                        : alloc?.holder
                          ? `${alloc.holder}（排他占用中）`
                          : "空闲可预约"}
                    </b>
                    <span>Sim-First 准入</span>
                    <b className={simVerified ? "pick-ok" : "pick-warn"}>
                      {simVerified
                        ? `已通过（${fmtTime(alloc?.simVerifiedAt)}）· 已持久化解锁真机`
                        : "未通过（需先完成放绳+操控云仿真）"}
                    </b>
                  </div>

                  {isAdmin && (
                    <div style={{ display: "flex", gap: 6, marginTop: 10, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className={`btn ${r?.latched ? "primary" : ""}`}
                        style={{ height: 24, padding: "0 10px", fontSize: 11 }}
                        disabled={isBusy}
                        onClick={() => void onResetRealEstop(st.id)}
                        title="现场确认真机安全扶稳后，一键复位 Orin 桥急停、清 B 端 latched 并置为 READY"
                      >
                        {isBusy ? "复位中…" : "复位真机急停并置 READY"}
                      </button>
                      {(["READY", "PENDING_RESET", "CHARGING", "OFFLINE"] as StationOpsStatus[]).map(
                        (ops) => (
                          <button
                            key={ops}
                            type="button"
                            className="btn"
                            style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                            disabled={isBusy || (st.opsStatus === ops && !(ops === "READY" && r?.latched))}
                            onClick={() => void onSetOpsStatus(st.id, ops)}
                          >
                            设为 {ops}
                          </button>
                        ),
                      )}
                    </div>
                  )}

                  {r?.error && (
                    <div className="asset-error" style={{ marginTop: 10 }}>
                      {r.error}
                    </div>
                  )}

                  <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
                    {!isMine ? (
                      <>
                        {simVerified && r?.bOnline && st.opsStatus === "READY" && !isOccupiedByOther && (
                          <Link
                            className="btn primary block"
                            style={{ textAlign: "center" }}
                            href={`/m/workspace?route=real&station=${encodeURIComponent(st.id)}`}
                          >
                            已通过云仿真验收 · 直接进入真机测试 →
                          </Link>
                        )}
                        <button
                          type="button"
                          className={`btn ${simVerified ? "" : "primary"} block`}
                          disabled={!isReady || isOccupiedByOther || isBusy}
                          onClick={() => void onAllocateAndSim(st.id)}
                        >
                          {isBusy
                            ? "正在分配工位…"
                            : isOccupiedByOther
                              ? `工位已被 ${alloc?.holder} 占用`
                              : !isReady
                                ? "B 端未就绪（请先点击右上角「检查就绪」）"
                                : "分配工位并进入云仿真"}
                        </button>
                      </>
                    ) : (
                      <>
                        <div style={{ display: "flex", gap: 8 }}>
                          <Link
                            className={`btn ${simVerified ? "" : "primary"}`}
                            style={{ flex: 1, textAlign: "center" }}
                            href={`/m/workspace?route=sim&station=${encodeURIComponent(st.id)}`}
                          >
                            {simVerified ? "继续云仿真" : "进入云仿真（验收真机资格）"}
                          </Link>
                          {simVerified ? (
                            <Link
                              className="btn primary"
                              style={{ flex: 1, textAlign: "center" }}
                              href={`/m/workspace?route=real&station=${encodeURIComponent(st.id)}`}
                            >
                              进入真机测试
                            </Link>
                          ) : (
                            <button
                              type="button"
                              className="btn"
                              style={{ flex: 1 }}
                              disabled
                              title="请先在当前工位完成云仿真放绳并操控行走/挥手"
                            >
                              真机测试（待仿真验收）
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          className="btn block"
                          disabled={isBusy}
                          onClick={() => void onRelease(st.id)}
                        >
                          {isBusy ? "正在释放…" : "释放工位"}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
