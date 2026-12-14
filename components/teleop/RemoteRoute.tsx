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
import { devContainersApi, type DevRuntimeRevision } from "@/lib/api/devContainers";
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
  initialSessionId,
  initialDevRevisionId,
  readOnly = false,
  onSwitchRoute,
  onBack,
}: {
  backend: "real" | "sim";
  initialStationId?: string;
  initialPolicyId?: number;
  initialSessionId?: string;
  initialDevRevisionId?: string;
  readOnly?: boolean;
  onSwitchRoute?: (next: "sim" | "real", stationId?: string) => void;
  onBack: () => void;
}) {
  const store = useTeleop();
  const [stations, setStations] = useState<Station[]>([]);
  const [policies, setPolicies] = useState<PolicyArtifact[]>([]);
  const [scenes, setScenes] = useState<SceneArtifact[]>([]);
  const [devRevision, setDevRevision] = useState<DevRuntimeRevision | null>(null);
  const [verifyingDevRev, setVerifyingDevRev] = useState(false);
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
  const [logTab, setLogTab] = useState<"closed" | "events" | "container">("closed");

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

  useEffect(() => {
    if (!initialDevRevisionId) {
      setDevRevision(null);
      return;
    }
    let alive = true;
    void devContainersApi
      .getRevision(initialDevRevisionId)
      .then((rev) => {
        if (alive) setDevRevision(rev);
      })
      .catch((err) => {
        if (alive) {
          setError(err instanceof Error ? err.message : "无法读取开发容器运行版本记录");
        }
      });
    return () => {
      alive = false;
    };
  }, [initialDevRevisionId]);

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
          if (devRevision && !devRevision.sim_verified) {
            verifyTasks.push(
              devContainersApi
                .markRevisionSimVerified(devRevision.id, lease.session_id)
                .then((updatedRev) => {
                  setDevRevision(updatedRev);
                  teleop.log(
                    "info",
                    "browser",
                    `开发容器运行版本 ${updatedRev.id} 云仿真交互验收通过 (sim_verified ✓)，现在可运行 telehub real 选择真机工位`,
                  );
                })
                .catch(() => {
                  /* ignore */
                }),
            );
          } else if (mountedPolicyId) {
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
      const useDevLive = Boolean(devRevision || initialDevRevisionId);
      const attachedPolicy =
        !useDevLive && selectedPolicyId
          ? policies.find((p) => String(p.id) === selectedPolicyId) ?? null
          : null;
      const attachedSceneId =
        !useDevLive && backend === "sim" && selectedSceneId ? Number(selectedSceneId) : null;
      const simTier: "light" | "heavy" =
        useDevLive || (attachedPolicy && !attachedPolicy.image_id.includes("onnx"))
          ? "heavy"
          : "light";

      let acquired: LeaseResponse;
      if (backend === "sim" && initialSessionId) {
        // 优先复用 telehub sim 创建的活跃云仿真会话；若该会话已结束/超时则自动新建一条同 dev_rev 会话
        try {
          const existing = await leaseApi.getSimSession(initialSessionId);
          if (existing.status === "starting" || existing.status === "live") {
            acquired = existing;
          } else {
            acquired = await leaseApi.acquire({
              backend,
              station_id: sid,
              tier: simTier,
              policy_artifact_id: attachedPolicy?.id ?? null,
              scene_artifact_id: attachedSceneId,
              dev_revision_id: devRevision?.id ?? initialDevRevisionId ?? null,
            });
          }
        } catch {
          acquired = await leaseApi.acquire({
            backend,
            station_id: sid,
            tier: simTier,
            policy_artifact_id: attachedPolicy?.id ?? null,
            scene_artifact_id: attachedSceneId,
            dev_revision_id: devRevision?.id ?? initialDevRevisionId ?? null,
          });
        }
      } else {
        acquired = await leaseApi.acquire({
          backend,
          station_id: sid,
          tier: backend === "sim" ? simTier : undefined,
          policy_artifact_id: attachedPolicy?.id ?? null,
          scene_artifact_id: attachedSceneId,
          dev_revision_id: devRevision?.id ?? initialDevRevisionId ?? null,
        });
      }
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
          attached: Boolean(useDevLive || attachedPolicy),
          policyId: attachedPolicy?.id ?? null,
          policyName: useDevLive
            ? `dev_live · ${devRevision?.container_id ?? ""} (${devRevision?.id ?? initialDevRevisionId})`
            : attachedPolicy
              ? `${attachedPolicy.name} (${attachedPolicy.version})`
              : null,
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
  const hasVerifiedDevLive = Boolean(devRevision?.check_passed && devRevision?.sim_verified);
  const isStationSimVerified = devRevision
    ? hasVerifiedDevLive
    : simVerifiedLocal || Boolean(currentStation?.allocation?.simVerified) || hasVerifiedPolicyPassport;

  const confirmDevRevisionSimVerified = async () => {
    if (!devRevision) return;
    setVerifyingDevRev(true);
    try {
      const updated = await devContainersApi.markRevisionSimVerified(
        devRevision.id,
        lease?.session_id ?? null,
      );
      setDevRevision(updated);
      teleop.log(
        "info",
        "browser",
        `已手动确认开发容器版本 ${updated.id} 云仿真验收通过 (sim_verified ✓)`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "确认仿真验收失败");
    } finally {
      setVerifyingDevRev(false);
    }
  };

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
            {devRevision ? (
              <div
                className="asset-busy"
                style={{
                  marginBottom: 12,
                  borderColor: "#86efac",
                  background: "#ecfdf5",
                  color: "#166534",
                  lineHeight: 1.65,
                }}
              >
                <b>开发容器直连云仿真（dev_live · 免选工位）</b>
                <br />
                容器 <code className="mono">{devRevision.container_id}</code> · 版本{" "}
                <code className="mono">{devRevision.id}</code> · 实例{" "}
                <code className="mono">{devRevision.service_instance_id ?? "—"}</code>
                <br />
                代码 <code className="mono">{devRevision.code_sha256.slice(0, 12)}</code> · 模型{" "}
                <code className="mono">{devRevision.model_version}</code> · 场景{" "}
                <code className="mono">{devRevision.scene_version}</code> · 模式{" "}
                <code className="mono">{devRevision.policy_mode}</code>
                {initialSessionId && (
                  <>
                    <br />
                    已复用 CLI 创建的会话 <code className="mono">{initialSessionId}</code>，点击下方「启动云仿真」直接进入画面。
                  </>
                )}
              </div>
            ) : (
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
              ② <b>如需测试自定义 VLA/WBC 策略或自定义桌面环境</b>：可在「资产与策略 → 云端开发容器」运行 <code>telehub sim</code> 直连，或上传 BYOC 压缩包后在此下拉挂载。
            </div>
            )}

            {!devRevision && (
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
            )}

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
                <p className="section-label" style={{ marginTop: 0 }}>安全档位</p>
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
            {devRevision ? (
              <p className="prepare-note">
                开发容器运行版本 <b className="mono">{devRevision.id}</b>（容器{" "}
                <code className="mono">{devRevision.container_id}</code>）尚未通过云仿真验收 · 请先在容器终端运行{" "}
                <code className="mono">telehub sim</code> 并完成云仿真验证后再进入真机选工位。
              </p>
            ) : (
              <p className="prepare-note">
                工位 <b className="mono">{stationId || "station-g1-01"}</b> 尚未完成云仿真验收 · 先运行云仿真解锁真机
              </p>
            )}
            <div className="form-actions" style={{ marginTop: 14 }}>
              <button type="button" className="btn" onClick={onBack}>
                返回路线选择
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => onSwitchRoute?.("sim", stationId || "station-g1-01")}
              >
                {devRevision ? "前往该版本的云仿真验证" : "先去当前工位做云仿真"}
              </button>
            </div>
          </div>
        </section>
      );
    }
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {devRevision ? (
          <section className="panel">
            <div className="panel-head">
              <span>真机挂载 · 开发容器直连版本 (dev_live · 实时指纹核验)</span>
              <span className="chip ok">✓ 已过 check + sim_verified</span>
            </div>
            <div className="panel-body" style={{ fontSize: 12, lineHeight: 1.7 }}>
              <div>
                容器 <code className="mono">{devRevision.container_id}</code> · 运行版本{" "}
                <code className="mono">{devRevision.id}</code> · 活跃实例{" "}
                <code className="mono">{devRevision.service_instance_id ?? "—"}</code>
              </div>
              <div style={{ color: "var(--muted)" }}>
                代码 <code className="mono">{devRevision.code_sha256.slice(0, 12)}</code> · 模型{" "}
                <code className="mono">{devRevision.model_version}</code> · 依赖{" "}
                <code className="mono">{devRevision.env_hash.slice(0, 12)}</code> · 场景{" "}
                <code className="mono">{devRevision.scene_version}</code>
              </div>
              <div style={{ color: "var(--muted)", marginTop: 4 }}>
                请在下方选择具体物理工位并点击启动；申请真机租约时平台将实时向 B 端探测该容器 <code>:6000/health</code> 核对指纹一致后放行。
              </div>
            </div>
          </section>
        ) : (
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
        )}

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
                {devRevision && !devRevision.sim_verified && (
                  <button
                    type="button"
                    className="btn primary"
                    style={{ height: 26, fontSize: 11.5 }}
                    disabled={verifyingDevRev}
                    onClick={() => void confirmDevRevisionSimVerified()}
                  >
                    {verifyingDevRev ? "确认中…" : "确认仿真验收通过 (dev_live)"}
                  </button>
                )}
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
          <div
            className="panel"
            style={{
              marginTop: 6,
              overflow: "hidden",
            }}
          >
            <div
              className="panel-head"
              style={{
                height: 32,
                padding: "0 10px",
                gap: 8,
                fontSize: 11.5,
              }}
            >
              <span style={{ fontWeight: 600, flexShrink: 0 }}>日志</span>
              <span
                className="mono"
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  color: "var(--muted)",
                  fontSize: 11,
                }}
              >
                {store.events[0]
                  ? `[${store.events[0].source}] ${store.events[0].text}`
                  : "暂无事件"}
              </span>
              <div style={{ display: "inline-flex", gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  className={`btn ${logTab === "events" ? "primary" : "ghost"}`}
                  style={{ height: 22, padding: "0 8px", fontSize: 10.5 }}
                  onClick={() => setLogTab((cur) => (cur === "events" ? "closed" : "events"))}
                >
                  事件 ({store.events.length})
                </button>
                {(store.vla.attached || store.containerLogs.length > 0) && (
                  <button
                    type="button"
                    className={`btn ${logTab === "container" ? "primary" : "ghost"}`}
                    style={{ height: 22, padding: "0 8px", fontSize: 10.5 }}
                    onClick={() => setLogTab((cur) => (cur === "container" ? "closed" : "container"))}
                  >
                    容器日志 ({store.containerLogs.length})
                  </button>
                )}
                {logTab !== "closed" && (
                  <button
                    type="button"
                    className="btn ghost"
                    style={{ height: 22, padding: "0 6px", fontSize: 10.5 }}
                    onClick={() => setLogTab("closed")}
                  >
                    收起
                  </button>
                )}
              </div>
            </div>
            {logTab === "events" && (
              <div style={{ maxHeight: 150, overflowY: "auto" }}>
                <EventLog />
              </div>
            )}
            {logTab === "container" && (
              <LogTerminal
                title="策略容器实时日志流 (B → A)"
                status="live"
                logs={store.containerLogs}
                maxHeight={140}
                onClear={() => teleop.clearContainerLogs()}
              />
            )}
          </div>
        </div>

        <aside className="teleop-aside">
          <VlaControlPanel readOnly={effectiveReadOnly} devSlots={devRevision?.slots} />
          <LocoPanel readOnly={effectiveReadOnly} />
          <FsmBar readOnly={effectiveReadOnly} />
          <TelemetryPanel />
          <SessionPanel readOnly={effectiveReadOnly} onEnd={() => void endSession()} />
        </aside>
      </div>
    </>
  );
}
