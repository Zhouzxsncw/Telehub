"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import LogTerminal from "@/components/assets/LogTerminal";
import {
  artifactsApi,
  type PolicyArtifact,
  type SceneArtifact,
} from "@/lib/api/artifacts";
import { ApiError } from "@/lib/api/client";
import { leaseApi } from "@/lib/api/lease";
import { stationsApi } from "@/lib/api/stations";
import type { EdgeProfile, EdgeUpperBodyPose, LeaseResponse } from "@/lib/contract/edgeProtocol";
import type { SessionMode, Station } from "@/lib/contract/types";
import { createIntentReader } from "@/lib/input/intent";
import { registerEstopReconnect } from "@/lib/teleop/estop";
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
import VlaControlPanel from "./VlaControlPanel";

export default function RemoteRoute({
  backend,
  initialStationId,
  initialPolicyId,
  readOnly = false,
  onSwitchRoute,
  onBack,
}: {
  backend: "real" | "sim";
  initialStationId?: string;
  initialPolicyId?: number;
  readOnly?: boolean;
  onSwitchRoute?: (next: "sim" | "real", stationId?: string) => void;
  onBack: () => void;
}) {
  const store = useTeleop();
  const [stations, setStations] = useState<Station[]>([]);
  const [policies, setPolicies] = useState<PolicyArtifact[]>([]);
  const [scenes, setScenes] = useState<SceneArtifact[]>([]);
  const [selectedPolicyId, setSelectedPolicyId] = useState<string>(
    initialPolicyId ? String(initialPolicyId) : "",
  );
  const [selectedSceneId, setSelectedSceneId] = useState<string>("");
  const [loadingStations, setLoadingStations] = useState(backend === "real");
  const [stationId, setStationId] = useState(initialStationId || "station-g1-01");
  const [sessionMode, setSessionMode] = useState<SessionMode>(readOnly ? "observe" : "teleop");
  const [profile, setProfile] = useState<EdgeProfile>("safe");
  const [upperBodyPose, setUpperBodyPose] = useState<EdgeUpperBodyPose>("relaxed");
  const [resetSim, setResetSim] = useState(true);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lease, setLease] = useState<LeaseResponse | null>(null);
  const [simActiveSec, setSimActiveSec] = useState(0);
  const [simVerifiedLocal, setSimVerifiedLocal] = useState(false);

  const cleanupRef = useRef<(() => void) | null>(null);
  const simVerifiedSentRef = useRef(false);
  const leaseRef = useRef<LeaseResponse | null>(null);
  leaseRef.current = lease;

  const fetchStations = useCallback(async () => {
    if (backend === "real") setLoadingStations(true);
    setError("");
    try {
      const [list, pols, scs] = await Promise.all([
        stationsApi.list(),
        artifactsApi.listPolicies().catch(() => [] as PolicyArtifact[]),
        artifactsApi.listScenes().catch(() => [] as SceneArtifact[]),
      ]);
      setStations(list);
      setPolicies(pols);
      setScenes(scs);
      setStationId((prev) =>
        prev && list.some((s) => s.id === prev) ? prev : list[0]?.id ?? prev,
      );
      const cur = list.find((s) => s.id === (initialStationId || list[0]?.id));
      if (cur?.allocation?.simVerified) {
        setSimVerifiedLocal(true);
        simVerifiedSentRef.current = true;
      }
    } catch (err) {
      if (backend === "real") {
        setError(err instanceof Error ? err.message : "无法连接到平台服务器 A");
      }
    } finally {
      if (backend === "real") setLoadingStations(false);
    }
  }, [backend, initialStationId]);

  useEffect(() => {
    void fetchStations();
  }, [fetchStations]);

  // 方案 B（严格 Sim-First 验收）：云仿真下需 policy_live + 放绳 + 操控行走/挥手累计 >= 3.0s
  const SIM_VERIFY_TARGET_SEC = 3.0;
  useEffect(() => {
    if (backend !== "sim" || !lease || simVerifiedSentRef.current) return;
    let lastTelemetryAt: number | undefined;
    const timer = setInterval(() => {
      const s = teleop.get();
      const state = s.state;
      if (!state || !s.policyLive || s.estop.state !== "normal" || s.harness.enabled !== false ||
          (s.session.state !== "ready" && s.session.state !== "active")) return;
      if (state.clock.b === lastTelemetryAt) return;
      lastTelemetryAt = state.clock.b;
      // Free-standing verification must exclude the base motion of a fall.
      if (state.base.pos[2] < 0.55 || Math.abs(state.base.rpy[0]) > 0.5 ||
          Math.abs(state.base.rpy[1]) > 0.5) return;
      const [vx, vy, wz] = state.loco.measVel;
      const moving = s.intent?.deadman &&
        ((s.intent.speed > 0.05 && Math.hypot(vx, vy) > 0.05) ||
          (Math.abs(s.intent.loco.wz) > 0.05 && Math.abs(wz) > 0.05));
      const waving = s.motion.active || s.motion.lastStatus === "completed";
      const vlaActive = s.vla.active;
      if (!moving && !waving && !vlaActive) return;

      setSimActiveSec((prev) => {
        const next =
          waving && s.motion.lastStatus === "completed"
            ? SIM_VERIFY_TARGET_SEC
            : Math.min(SIM_VERIFY_TARGET_SEC, prev + 0.2);
        if (next >= SIM_VERIFY_TARGET_SEC && !simVerifiedSentRef.current) {
          simVerifiedSentRef.current = true;
          const sid = stationId || "station-g1-01";
          const mountedPolicyId = s.vla.policyId;
          const verifyTasks: Promise<unknown>[] = [
            stationsApi.markSimVerified(sid).then((updated) => {
              if (!updated.allocation?.simVerified) throw new Error("验收状态未更新");
              setSimVerifiedLocal(true);
              setStations((list) => list.map((x) => (x.id === updated.id ? updated : x)));
            }),
          ];
          if (mountedPolicyId) {
            verifyTasks.push(
              artifactsApi
                .markPolicySimVerified(mountedPolicyId)
                .then((updatedPol) => {
                  setPolicies((list) => list.map((p) => (p.id === updatedPol.id ? updatedPol : p)));
                  teleop.log(
                    "info",
                    "browser",
                    `策略「${updatedPol.name}」第 2 道云仿真交互验收通过 (sim_verified ✓)，已解锁真机评测`,
                  );
                })
                .catch(() => {
                  /* 若策略尚未过第 1 道冒烟验签，仍保留基础遥操解锁 */
                }),
            );
          }
          void Promise.all(verifyTasks)
            .then(() => {
              teleop.log("info", "browser", `Sim-First 验收通过：当前用户已持久化解锁 ${sid} 真机测试`);
            })
            .catch(() => {
              simVerifiedSentRef.current = false;
            });
        }
        return next;
      });
    }, 200);
    return () => clearInterval(timer);
  }, [backend, lease, stationId]);

  const attemptRef = useRef(0);
  const teardown = useCallback(() => {
    attemptRef.current++;
    cleanupRef.current?.();
    cleanupRef.current = null;
    teleop.setTransport(null);
  }, []);

  useEffect(() => () => teardown(), [teardown]);

  const startSession = async (): Promise<boolean> => {
    setError("");
    setBusy(true);
    teardown();
    const attempt = attemptRef.current;
    let acquiredId: string | undefined;
    teleop.reset(true);

    try {
      const sid = stationId || "station-g1-01";
      const attachedPolicy = selectedPolicyId
        ? policies.find((p) => String(p.id) === selectedPolicyId) ?? null
        : null;
      const attachedSceneId =
        backend === "sim" && selectedSceneId ? Number(selectedSceneId) : null;
      const simTier: "light" | "heavy" =
        attachedPolicy && !attachedPolicy.image_id.includes("onnx") ? "heavy" : "light";

      const acquired = await leaseApi.acquire({
        backend,
        station_id: sid,
        tier: backend === "sim" ? simTier : undefined,
        policy_artifact_id: attachedPolicy?.id ?? null,
        scene_artifact_id: attachedSceneId,
      });
      acquiredId = acquired.session_id;
      if (attempt !== attemptRef.current) throw new Error("会话已取消");
      setLease(acquired);

      teleop.set({
        route: backend,
        session: {
          id: acquired.session_id,
          stationId: sid,
          state: "allocating",
          since: Date.now(),
        },
        vla: {
          attached: Boolean(attachedPolicy),
          policyId: attachedPolicy?.id ?? null,
          policyName: attachedPolicy ? `${attachedPolicy.name} (${attachedPolicy.version})` : null,
          ready: false,
          active: false,
          prompt: "",
        },
        containerLogs: [],
        harness: { enabled: backend === "sim" ? true : null, pelvisZ: null, releasedAt: null },
        preflightPassed: true,
      });

      const selectedStation = stations.find((s) => s.id === stationId);
      const effectiveProfile: EdgeProfile = backend === "real" ? "safe" : profile;
      const transport = new RemoteTransport(acquired.session_id, backend, {
        wsControlUrl: acquired.ws_control_url,
        mode: sessionMode,
        resetSim,
        host: selectedStation?.host,
        profile: effectiveProfile,
        upperBodyPose,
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

      let stopLoop: (() => void) | undefined;
      cleanupRef.current = () => {
        stopLoop?.();
        unsubMsg();
        unsubLink();
        transport.close();
      };
      const ack = await transport.connect();
      if (attempt !== attemptRef.current) throw new Error("会话已取消");

      const reader = createIntentReader({
        limits: ack.loco.limits,
        profile: effectiveProfile,
        dpadControlsArm: backend === "sim",
      });
      stopLoop = startCmdLoop(transport, reader);
      return true;
    } catch (err) {
      if (acquiredId) await leaseApi.release(acquiredId).catch(() => {});
      if (attempt !== attemptRef.current) return false;
      cleanupRef.current?.();
      cleanupRef.current = null;
      teleop.setTransport(null);
      setLease(null);
      if (err instanceof ApiError && err.code === "LEASE_CONFLICT") {
        const d = err.details as { holder?: string; etaS?: number } | undefined;
        setError(
          `租约冲突 (409)：当前已被 ${d?.holder ?? "其他控制者"} 占用${d?.etaS ? `，预计 ${Math.ceil(d.etaS / 60)} 分钟后释放` : ""}`,
        );
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
      teleop.set({ session: { id: null, state: "idle", since: Date.now() } });
      return false;
    } finally {
      if (attempt === attemptRef.current) setBusy(false);
    }
  };

  const startSessionRef = useRef(startSession);
  startSessionRef.current = startSession;

  useEffect(() => {
    registerEstopReconnect(async () => {
      const oldSid = leaseRef.current?.session_id;
      teardown();
      if (oldSid) {
        await leaseApi.release(oldSid).catch(() => {});
      }
      return await startSessionRef.current();
    });
    return () => {
      registerEstopReconnect(null);
    };
  }, [teardown]);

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

  const switchToRealAfterSim = async () => {
    const sid = lease?.session_id;
    teleop.getTransport()?.gracefulStop?.();
    if (sid) {
      try {
        await leaseApi.release(sid);
      } catch {
        const reason = "仿真租约释放未确认，请检查 A 的连接后重试";
        setError(reason);
        teleop.log("error", "A", reason);
        return;
      }
    }
    teardown();
    setLease(null);
    onSwitchRoute?.("real", stationId || "station-g1-01");
  };

  const releaseAllocatedStation = async () => {
    await endSession();
    await stationsApi.release(stationId || "station-g1-01").catch(() => {});
    setSimVerifiedLocal(false);
    simVerifiedSentRef.current = false;
    setSimActiveSec(0);
    onBack();
  };

  const currentStation = stations.find((s) => s.id === stationId) ?? stations[0];
  const selectedPolicyObj = selectedPolicyId
    ? policies.find((p) => String(p.id) === selectedPolicyId) ?? null
    : null;
  const hasVerifiedPolicyPassport = Boolean(
    selectedPolicyObj?.verified && selectedPolicyObj?.sim_verified,
  );
  const isStationSimVerified =
    simVerifiedLocal || Boolean(currentStation?.allocation?.simVerified) || hasVerifiedPolicyPassport;

  const st = store.session.state;

  if (st === "idle") {
    if (backend === "sim") {
      return (
        <section className="panel">
          <div className="panel-head">
            <span>启动云仿真会话（多用户并发池 · 支持 SONIC 遥操与 VLA 热切换）</span>
            <Link className="btn" href="/m/assets" style={{ height: 24, fontSize: 11 }}>
              上传策略 / 场景 →
            </Link>
          </div>
          <div className="panel-body">
            <div
              className="asset-busy"
              style={{
                marginBottom: 12,
                borderColor: "#bfdbfe",
                background: "#eff6ff",
                color: "#1e40af",
                lineHeight: 1.6,
              }}
            >
              <b>使用说明：</b>
              <br />
              ① <b>不挂载策略与场景时</b>：默认使用 <b>平台内置 SONIC 策略 + 默认空地仿真场景</b>，可直接启动完成手柄遥操与 Sim-First 真机资格验收；
              <br />
              ② <b>如需测试自定义 VLA/WBC 策略或自定义桌面环境</b>：请先前往{" "}
              <Link href="/m/assets" style={{ color: "#1d4ed8", textDecoration: "underline", fontWeight: 600 }}>
                资产与策略库 (/m/assets)
              </Link>{" "}
              上传 <code>.zip</code> 包并执行冒烟验签，再回到此处下拉挂载。
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 12, marginTop: 8 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                挂载云端策略包（可选 · 支持会话内 VLA 热切换）
                <select
                  className="input"
                  value={selectedPolicyId}
                  onChange={(e) => setSelectedPolicyId(e.target.value)}
                >
                  <option value="">默认：不挂载（平台内置 SONIC 手柄遥操 · 轻量档）</option>
                  {policies.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name} ({p.version}) · {p.verified ? "✓ verified" : "待验签"} · {p.policy_mode}
                    </option>
                  ))}
                </select>
                {policies.length === 0 && (
                  <span style={{ fontSize: 11, color: "var(--muted)" }}>
                    当前账号暂无自定义策略包，默认使用内置 SONIC。
                  </span>
                )}
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                挂载云仿真环境场景包（可选）
                <select
                  className="input"
                  value={selectedSceneId}
                  onChange={(e) => setSelectedSceneId(e.target.value)}
                >
                  <option value="">默认：平台标准空地仿真场景</option>
                  {scenes.map((sc) => (
                    <option key={sc.id} value={String(sc.id)}>
                      {sc.name} ({sc.robot_model})
                    </option>
                  ))}
                </select>
                {scenes.length === 0 && (
                  <span style={{ fontSize: 11, color: "var(--muted)" }}>
                    未上传自定义场景时默认加载平台标准空地环境。
                  </span>
                )}
              </label>
            </div>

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

              <div>
                <p className="section-label" style={{ marginTop: 0 }}>安全档位 (v1.5)</p>
                <div className="seg" style={{ width: "auto" }}>
                  {(["safe", "full"] as EdgeProfile[]).map((p) => (
                    <button
                      key={p}
                      type="button"
                      className={profile === p ? "active" : ""}
                      onClick={() => setProfile(p)}
                    >
                      {p === "safe" ? "稳健 (safe)" : "全动作 (full)"}
                    </button>
                  ))}
                </div>
              </div>

              <label className="agree" style={{ marginTop: 14 }}>
                <input
                  type="checkbox"
                  checked={upperBodyPose === "relaxed"}
                  onChange={(e) => setUpperBodyPose(e.target.checked ? "relaxed" : "default")}
                />
                上肢防甩臂姿态 (relaxed)
              </label>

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
    if (!isStationSimVerified) {
      return (
        <section className="panel">
          <div className="panel-head">真机准入闸门 · Sim-First</div>
          <div className="panel-body">
            <p className="prepare-note">
              工位 <b className="mono">{stationId || "station-g1-01"}</b> 尚未完成云仿真验收。
              根据平台安全规范（v2.0 Sim-First），需先在当前工位运行云仿真：<b>策略就绪 → 放绳 → 操控行走或挥手（≥ 3 秒）</b>，验收通过后自动解锁真机测试。
            </p>
            <div className="form-actions" style={{ marginTop: 14 }}>
              <button type="button" className="btn" onClick={onBack}>
                返回路线选择
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => onSwitchRoute?.("sim", stationId || "station-g1-01")}
              >
                先去当前工位做云仿真
              </button>
            </div>
          </div>
        </section>
      );
    }
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <section className="panel">
          <div className="panel-head">
            <span>真机评测策略挂载（须同时通过 ① 冒烟 verified + ② 云仿真 sim_verified）</span>
            <div className="sp">
              <Link className="btn" href="/m/assets" style={{ height: 24, fontSize: 11 }}>
                前往资产与策略库验签
              </Link>
            </div>
          </div>
          <div className="panel-body">
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, maxWidth: 540 }}>
              选择挂载至真机工位的 VLA / WBC 策略包
              <select
                className="input"
                value={selectedPolicyId}
                onChange={(e) => setSelectedPolicyId(e.target.value)}
              >
                <option value="">不挂载自定义策略（纯 SONIC 手柄遥操）</option>
                {policies.map((p) => {
                  const canReal = p.verified && p.sim_verified;
                  const tag = canReal
                    ? "✓ 双验签通过 · 可上真机"
                    : p.verified
                      ? "仅过 ① 冒烟 · 待 ② 云仿真验收"
                      : "未过 ① 冒烟验签";
                  return (
                    <option key={p.id} value={String(p.id)} disabled={!canReal}>
                      {p.name} ({p.version}) · {tag}
                    </option>
                  );
                })}
              </select>
            </label>
          </div>
        </section>

        <RealRental
          stations={stations}
          loading={loadingStations}
          error={error}
          stationId={stationId}
          agreed={agreed}
          busy={busy}
          simVerified={isStationSimVerified}
          onSelect={setStationId}
          onAgree={setAgreed}
          onStart={() => void startSession()}
          onRefresh={() => void fetchStations()}
        />
      </div>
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
          {backend === "sim" && (
            <div className="practice-bar" style={{ marginBottom: 8 }}>
              <span className="prepare-note" style={{ margin: 0 }}>
                工位 <b className="mono">{stationId || "station-g1-01"}</b> ·{" "}
                {isStationSimVerified ? (
                  <b className="pick-ok">云仿真验收已通过 ✓（已解锁真机测试）</b>
                ) : (
                  <>
                    Sim-First 验收：
                    <b className={store.policyLive ? "pick-ok" : ""}>
                      1. 策略就绪{store.policyLive ? " ✓" : "…"}
                    </b>{" "}
                    →{" "}
                    <b className={store.harness.enabled === false ? "pick-ok" : ""}>
                      2. 放绳{store.harness.enabled === false ? " ✓" : "…"}
                    </b>{" "}
                    →{" "}
                    <b>
                      3. 操控行走/挥手 ({simActiveSec.toFixed(1)}s / {SIM_VERIFY_TARGET_SEC.toFixed(1)}s)
                    </b>
                  </>
                )}
              </span>
              <div style={{ display: "inline-flex", gap: 6 }}>
                {isStationSimVerified && onSwitchRoute && (
                  <button
                    type="button"
                    className="btn primary"
                    style={{ height: 26, fontSize: 11.5 }}
                    onClick={() => void switchToRealAfterSim()}
                  >
                    切入真机测试
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  style={{ height: 26, fontSize: 11.5 }}
                  onClick={() => void releaseAllocatedStation()}
                >
                  释放工位
                </button>
              </div>
            </div>
          )}
          {backend === "real" && lease ? (
            <MediaView
              stationId={stationId || "station-g1-01"}
              sessionId={lease.session_id}
              wsVideoUrl={lease.ws_video_url}
              panoramicWhepUrl={lease.panoramic_whep_url}
            />
          ) : lease ? (
            <StateView sessionId={lease.session_id} wsVideoUrl={lease.ws_video_url} />
          ) : null}
          <EventLog />
          {(store.vla.attached || store.containerLogs.length > 0) && (
            <div style={{ marginTop: 10 }}>
              <LogTerminal
                title="策略容器实时日志流 (B → A)"
                status="live"
                logs={store.containerLogs}
                maxHeight={220}
                onClear={() => teleop.clearContainerLogs()}
              />
            </div>
          )}
        </div>

        <aside className="teleop-aside">
          <VlaControlPanel readOnly={effectiveReadOnly} />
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
