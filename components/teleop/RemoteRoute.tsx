"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api/client";
import { sessionsApi } from "@/lib/api/sessions";
import { stationsApi } from "@/lib/api/stations";
import type { Station } from "@/lib/contract/types";
import { createIntentReader } from "@/lib/input/intent";
import { G1_ROBOT_ID, G1_SCENE_ID } from "@/lib/sim/g1";
import { registerEstopFallback } from "@/lib/teleop/estop";
import { startCmdLoop } from "@/lib/teleop/loop";
import { teleop, useTeleop } from "@/lib/teleop/store";
import { RemoteTransport } from "@/lib/teleop/transport/remote";
import EventLog from "./EventLog";
import FsmBar from "./FsmBar";
import LinkBar from "./LinkBar";
import LocoPanel from "./LocoPanel";
import MediaView from "./MediaView";
import Preflight from "./Preflight";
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
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);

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

  useEffect(() => {
    registerEstopFallback((sid) => sessionsApi.estop(sid));
  }, []);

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
      const created = await sessionsApi.create(
        backend === "real"
          ? { backend: "real", stationId }
          : { backend: "sim", sceneId: G1_SCENE_ID, robotId: G1_ROBOT_ID },
      );
      setSessionId(created.id);
      teleop.set({
        route: backend,
        session: {
          id: created.id,
          stationId: created.stationId,
          state: created.state,
          since: Date.now(),
        },
        preflightPassed: false,
      });

      const unsubSse = sessionsApi.events(created.id, (msg) => {
        teleop.handleServerMessage(msg);
      });

      const transport = new RemoteTransport(created.id, backend);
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
      const reader = createIntentReader({ limits: ack.loco.limits });
      const stopLoop = startCmdLoop(transport, reader);

      cleanupRef.current = () => {
        stopLoop();
        unsubMsg();
        unsubLink();
        unsubSse();
        transport.close();
      };
    } catch (err) {
      if (err instanceof ApiError && err.code === "LEASE_CONFLICT") {
        const d = err.details as { holder?: string; etaS?: number } | undefined;
        setError(
          `工位已被 ${d?.holder ?? "他人"} 占用${d?.etaS ? `，预计 ${Math.ceil(d.etaS / 60)} 分钟后释放` : ""}`,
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
    const sid = sessionId;
    if (sid) {
      await sessionsApi.end(sid).catch(() => {});
    }
    teardown();
    teleop.set({
      session: { ...teleop.get().session, state: "ended", since: Date.now() },
    });
  };

  const st = store.session.state;

  // 1. Not started yet
  if (st === "idle") {
    if (backend === "sim") {
      return (
        <section className="panel">
          <div className="panel-head">启动云仿真会话（B headless MuJoCo）</div>
          <div className="panel-body">
            <p className="prepare-note">
              将通过平台服务器 A 在算力节点 B 启动执行沙盒与 headless MuJoCo，关节状态推回浏览器
              three.js 渲染。
            </p>
            {error && <p className="wallet-warn">{error}</p>}
            <div className="form-actions" style={{ marginTop: 12 }}>
              <button type="button" className="btn" onClick={onBack}>
                返回
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => void startSession()}
              >
                {busy ? "创建中…" : "启动云仿真"}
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

  // 2. Provisioning / queued / failed
  if (st === "requested" || st === "queued" || st === "allocating" || st === "failed") {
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

  // 3. Ended summary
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
                setSessionId(null);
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

  // 4. Preflight or live operation
  const showPreflight = !store.preflightPassed && (st === "preflight" || st === "ready");

  return (
    <>
      <LinkBar />
      <div className="teleop">
        <div className="teleop-main">
          {showPreflight ? (
            <>
              <Preflight
                onPass={() => teleop.set({ preflightPassed: true })}
                onCancel={() => void endSession()}
              />
              {backend === "real" && sessionId && (
                <div style={{ height: 220 }}>
                  <MediaView sessionId={sessionId} />
                </div>
              )}
            </>
          ) : backend === "real" && sessionId ? (
            <MediaView sessionId={sessionId} />
          ) : (
            <StateView />
          )}
          <EventLog />
        </div>

        <aside className="teleop-aside">
          <LocoPanel readOnly={readOnly} />
          <FsmBar readOnly={readOnly} />
          <TelemetryPanel />
          <SessionPanel readOnly={readOnly} onEnd={() => void endSession()} />
        </aside>
      </div>
    </>
  );
}
