"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api/client";
import { leaseApi } from "@/lib/api/lease";
import { stationsApi } from "@/lib/api/stations";
import type { LeaseResponse } from "@/lib/contract/edgeProtocol";
import type { SessionMode, Station } from "@/lib/contract/types";
import { createIntentReader } from "@/lib/input/intent";
import { startCmdLoop } from "@/lib/teleop/loop";
import { teleop, useTeleop } from "@/lib/teleop/store";
import { RemoteTransport } from "@/lib/teleop/transport/remote";
import EventLog from "./EventLog";
import FsmBar from "./FsmBar";
import LinkBar from "./LinkBar";
import LocoPanel from "./LocoPanel";
import MediaView from "./MediaView";
import MotionPanel from "./MotionPanel";
import RealProvisioning from "./RealProvisioning";
import RealRental from "./RealRental";
import SessionPanel from "./SessionPanel";
import StateView from "./StateView";
import TelemetryPanel from "./TelemetryPanel";

export default function RemoteRoute({
  backend,
  initialStationId,
  readOnly = false,
  onBack,
}: {
  backend: "real" | "sim";
  initialStationId?: string;
  readOnly?: boolean;
  onBack: () => void;
}) {
  const store = useTeleop();
  const [stations, setStations] = useState<Station[]>([]);
  const [loadingStations, setLoadingStations] = useState(backend === "real");
  const [stationId, setStationId] = useState(initialStationId || "");
  const [sessionMode, setSessionMode] = useState<SessionMode>(readOnly ? "observe" : "teleop");
  const [resetSim, setResetSim] = useState(true);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lease, setLease] = useState<LeaseResponse | null>(null);

  const cleanupRef = useRef<(() => void) | null>(null);

  const fetchStations = useCallback(async () => {
    if (backend !== "real") return;
    setLoadingStations(true);
    setError("");
    try {
      const list = await stationsApi.list();
      setStations(list);
      setStationId((prev) =>
        prev && list.some((s) => s.id === prev) ? prev : list[0]?.id ?? "",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法连接到平台服务器 A");
    } finally {
      setLoadingStations(false);
    }
  }, [backend]);

  useEffect(() => {
    void fetchStations();
  }, [fetchStations]);

  const teardown = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    teleop.setTransport(null);
  }, []);

  useEffect(() => () => teardown(), [teardown]);

  const startSession = async () => {
    setError("");
    setBusy(true);
    teardown();
    teleop.reset(true);

    try {
      const acquired = await leaseApi.acquire({
        backend,
        station_id: backend === "real" ? stationId : undefined,
      });
      setLease(acquired);

      teleop.set({
        route: backend,
        session: {
          id: acquired.session_id,
          stationId: backend === "real" ? stationId : undefined,
          state: "allocating",
          since: Date.now(),
        },
        harness: { enabled: backend === "sim" ? true : null, pelvisZ: null, releasedAt: null },
        preflightPassed: true,
      });

      const selectedStation = stations.find((s) => s.id === stationId);
      const transport = new RemoteTransport(acquired.session_id, backend, {
        wsControlUrl: acquired.ws_control_url,
        mode: sessionMode,
        resetSim,
        host: selectedStation?.host,
      });
      teleop.setTransport(transport);

      const unsubMsg = transport.onMessage((m) => teleop.handleServerMessage(m));
      const unsubLink = transport.onLinkChange((health, rttMs) => {
        teleop.set((prev) => ({
          links: {
            ...prev.links,
            browser_a: {
              health,
              rttMs: rttMs !== undefined ? rttMs : prev.links.browser_a.rttMs,
            },
          },
        }));
      });

      const ack = await transport.connect();
      teleop.applyHello(ack);

      const reader = createIntentReader({
        limits: ack.loco.limits,
        dpadControlsArm: backend === "sim",
      });
      const stopLoop = startCmdLoop(transport, reader);

      cleanupRef.current = () => {
        stopLoop();
        unsubMsg();
        unsubLink();
        transport.close();
      };
    } catch (err) {
      if (err instanceof ApiError && (err.status === 409 || err.code === "LEASE_CONFLICT")) {
        const d = err.details as { holder?: string; etaS?: number } | undefined;
        setError(
          `租约冲突 (409)：当前已被 ${d?.holder ?? "其他控制者"} 占用${d?.etaS ? `，预计 ${Math.ceil(d.etaS / 60)} 分钟后释放` : ""}`,
        );
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
      teleop.set({ session: { id: null, state: "idle", since: Date.now() } });
    } finally {
      setBusy(false);
    }
  };

  const endSession = async () => {
    const sid = lease?.session_id;
    teleop.getTransport()?.gracefulStop?.();
    if (sid) {
      await leaseApi.release(sid).catch(() => {});
    }
    teardown();
    teleop.set({
      session: { ...teleop.get().session, state: "ended", since: Date.now() },
    });
  };

  const st = store.session.state;

  if (st === "idle") {
    if (backend === "sim") {
      return (
        <section className="panel">
          <div className="panel-head">启动云仿真会话（B headless MuJoCo · v1.3 双相机 + 显式放绳）</div>
          <div className="panel-body">
            <p className="prepare-note">
              通过平台 A 透传连接 B 端仿真：直接展示 B 端推送的第三视角（<code>camera_third</code>
              ）与第一人称（<code>camera_4</code>）双路视频，策略就绪后在右侧点击「放绳」即可手柄遥操。
            </p>

            <div style={{ display: "flex", gap: 16, alignItems: "center", marginTop: 12, flexWrap: "wrap" }}>
              <div>
                <p className="section-label" style={{ marginTop: 0 }}>会话模式</p>
                <div className="seg" style={{ width: "auto" }}>
                  {(["teleop", "auto", "observe"] as SessionMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      disabled={readOnly && m !== "observe"}
                      className={sessionMode === m ? "active" : ""}
                      onClick={() => setSessionMode(m)}
                    >
                      {m === "teleop" ? "遥操 (teleop)" : m === "auto" ? "自主站立 (auto)" : "只看 (observe)"}
                    </button>
                  ))}
                </div>
              </div>

              <label className="agree" style={{ marginTop: 14 }}>
                <input
                  type="checkbox"
                  checked={resetSim}
                  onChange={(e) => setResetSim(e.target.checked)}
                />
                建连前自动复位仿真机器人位姿 (reset_sim)
              </label>
            </div>

            {error && <p className="wallet-warn" style={{ marginTop: 10 }}>{error}</p>}
            <div className="form-actions" style={{ marginTop: 14 }}>
              <button type="button" className="btn" onClick={onBack}>
                返回
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => void startSession()}
              >
                {busy ? "连接平台 A 中…" : "启动云仿真"}
              </button>
            </div>
          </div>
        </section>
      );
    }
    return (
      <RealRental
        stations={stations}
        loading={loadingStations}
        error={error}
        stationId={stationId}
        agreed={agreed}
        busy={busy}
        onSelect={setStationId}
        onAgree={setAgreed}
        onStart={() => void startSession()}
        onRefresh={() => void fetchStations()}
      />
    );
  }

  if (
    st === "requested" ||
    st === "queued" ||
    st === "allocating" ||
    st === "starting" ||
    st === "failed"
  ) {
    return (
      <RealProvisioning
        state={st}
        reason={store.session.reason}
        stationLabel={store.session.stationId ?? "B 仿真沙盒"}
        queuePosition={store.session.queuePosition}
        onRetry={() => void startSession()}
        onCancel={() => void endSession().then(onBack)}
      />
    );
  }

  if (st === "ending" || st === "ended") {
    const durationS = store.stats.startedAt
      ? Math.round((Date.now() - store.stats.startedAt) / 1000)
      : 0;
    return (
      <section className="panel">
        <div className="panel-head">会话已结束</div>
        <div className="panel-body">
          <div className="kv" style={{ maxWidth: 340 }}>
            <span>会话 ID</span>
            <b className="mono">{store.session.id ?? "—"}</b>
            <span>结束原因</span>
            <b className="mono">{store.session.reason || "正常退出"}</b>
            <span>运行时长</span>
            <b className="mono">{durationS} s</b>
            <span>急停次数</span>
            <b className="mono">{store.stats.estopCount}</b>
            <span>安全拦截次数</span>
            <b className="mono">{store.stats.interceptCount}</b>
          </div>
          <div className="form-actions" style={{ marginTop: 14 }}>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                teleop.reset();
                setLease(null);
                onBack();
              }}
            >
              返回路线选择
            </button>
          </div>
        </div>
      </section>
    );
  }

  const effectiveReadOnly = readOnly || sessionMode === "observe";

  return (
    <>
      <LinkBar />
      <div className="teleop">
        <div className="teleop-main">
          {backend === "real" && lease ? (
            <MediaView
              sessionId={lease.session_id}
              wsVideoUrl={lease.ws_video_url}
              panoramicWhepUrl={lease.panoramic_whep_url}
            />
          ) : lease ? (
            <StateView sessionId={lease.session_id} wsVideoUrl={lease.ws_video_url} />
          ) : null}
          <EventLog />
        </div>

        <aside className="teleop-aside">
          <LocoPanel readOnly={effectiveReadOnly} />
          <MotionPanel readOnly={effectiveReadOnly} />
          <FsmBar readOnly={effectiveReadOnly} />
          <TelemetryPanel />
          <SessionPanel readOnly={effectiveReadOnly} onEnd={() => void endSession()} />
        </aside>
      </div>
    </>
  );
}
