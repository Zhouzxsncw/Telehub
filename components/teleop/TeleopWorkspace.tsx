"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import CameraPanel from "@/components/teleop/CameraPanel";
import ControlPanel from "@/components/teleop/ControlPanel";
import EventLog from "@/components/teleop/EventLog";
import LeaseBanner, { type Lease } from "@/components/teleop/LeaseBanner";
import RealProvisioning from "@/components/teleop/RealProvisioning";
import RealRental from "@/components/teleop/RealRental";
import SessionPanel from "@/components/teleop/SessionPanel";
import TelemetryPanel from "@/components/teleop/TelemetryPanel";
import ModeSwitch, { type RunMode } from "@/components/platform/ModeSwitch";
import SimPrepare, { type PrepareSource } from "@/components/sim/SimPrepare";
import SimStage from "@/components/sim/SimStage";
import {
  COMPUTE_PLANS,
  REAL_ROBOTS,
  RUNTIME_FEE_PER_HOUR,
  RUNTIME_IMAGES,
  TELEOP_SESSION,
} from "@/lib/mock";
import { BUILTIN_ROBOT, BUILTIN_SCENE } from "@/lib/sim/builtin";
import { composeSceneRobot } from "@/lib/sim/compose";
import { fileMapFromXml, type SimAssetFiles } from "@/lib/sim/engine";
import {
  G1_ROBOT_ENTRY,
  G1_ROBOT_ID,
  G1_ROBOT_NAME,
  G1_ROBOT_STATS,
  G1_SCENE_ENTRY,
  G1_SCENE_ID,
  G1_SCENE_NAME,
  G1_SCENE_STATS,
  G1_SCENE_XML,
  loadG1RobotFiles,
} from "@/lib/sim/g1";
import { listStoredAssets, type AssetKind, type AssetStats } from "@/lib/sim/store";

const REAL_CAMERAS = [
  {
    id: "head",
    label: "真机第一视角 · head_cam",
    resolution: "1280×720",
    fps: 30,
    primary: true,
  },
  {
    id: "scene",
    label: "真机第三视角 · scene_cam",
    resolution: "1280×720",
    fps: 30,
  },
];

type AssetItem = {
  id: string;
  name: string;
  entry: string;
  kind: AssetKind;
  builtin?: boolean;
  stats?: AssetStats | null;
  files?: SimAssetFiles;
  loadFiles?: (onProgress?: (loaded: number, total: number) => void) => Promise<SimAssetFiles>;
};

type RealPhase = "plan" | "provisioning" | "live";

function builtinScene(): AssetItem {
  return {
    id: BUILTIN_SCENE.id,
    name: BUILTIN_SCENE.name,
    entry: BUILTIN_SCENE.entry,
    files: fileMapFromXml(BUILTIN_SCENE.xml, BUILTIN_SCENE.entry),
    kind: "scene",
    builtin: true,
    stats: BUILTIN_SCENE.stats,
  };
}

function builtinRobot(): AssetItem {
  return {
    id: BUILTIN_ROBOT.id,
    name: BUILTIN_ROBOT.name,
    entry: BUILTIN_ROBOT.entry,
    files: fileMapFromXml(BUILTIN_ROBOT.xml, BUILTIN_ROBOT.entry),
    kind: "robot",
    builtin: true,
    stats: BUILTIN_ROBOT.stats,
  };
}

function g1Scene(): AssetItem {
  return {
    id: G1_SCENE_ID,
    name: G1_SCENE_NAME,
    entry: G1_SCENE_ENTRY,
    files: fileMapFromXml(G1_SCENE_XML, G1_SCENE_ENTRY),
    kind: "scene",
    builtin: true,
    stats: G1_SCENE_STATS,
  };
}

function g1Robot(): AssetItem {
  return {
    id: G1_ROBOT_ID,
    name: G1_ROBOT_NAME,
    entry: G1_ROBOT_ENTRY,
    kind: "robot",
    builtin: true,
    stats: G1_ROBOT_STATS,
    loadFiles: loadG1RobotFiles,
  };
}

export default function TeleopWorkspace() {
  const [mode, setMode] = useState<RunMode>("sim");

  const [items, setItems] = useState<AssetItem[]>([
    builtinScene(),
    builtinRobot(),
    g1Scene(),
    g1Robot(),
  ]);
  const [source, setSource] = useState<PrepareSource>("compose");
  const [sceneId, setSceneId] = useState(BUILTIN_SCENE.id);
  const [robotId, setRobotId] = useState(BUILTIN_ROBOT.id);
  const [bundleId, setBundleId] = useState("");
  const [prepareError, setPrepareError] = useState("");
  const [prepareBusy, setPrepareBusy] = useState("");
  const [started, setStarted] = useState(false);
  const [active, setActive] = useState<{ files: SimAssetFiles; name: string } | null>(null);

  const [realPhase, setRealPhase] = useState<RealPhase>("plan");
  const [serverId, setServerId] = useState(COMPUTE_PLANS[0].id);
  const [realRobotId, setRealRobotId] = useState(REAL_ROBOTS[0].id);
  const [imageTag, setImageTag] = useState(RUNTIME_IMAGES[0].tag);
  const [agreed, setAgreed] = useState(false);
  const [lease, setLease] = useState<Lease | null>(null);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    listStoredAssets()
      .then((rows) => {
        if (cancelled) return;
        const stored: AssetItem[] = rows.map((row) => ({
          id: row.id,
          name: row.name,
          entry: row.entry,
          files: { entry: row.entry, files: row.files },
          kind: row.kind ?? "bundle",
          stats: row.stats,
        }));
        setItems([builtinScene(), builtinRobot(), g1Scene(), g1Robot(), ...stored]);

        const sceneParam = params.get("scene");
        const robotParam = params.get("robot");
        const bundleParam = params.get("bundle");
        const legacy = params.get("asset");

        if (sceneParam) {
          setSceneId(sceneParam);
          setSource("compose");
        } else if (robotParam) {
          setRobotId(robotParam);
          setSource("compose");
          if (robotParam === G1_ROBOT_ID) setSceneId(G1_SCENE_ID);
        } else if (bundleParam) {
          setBundleId(bundleParam);
          setSource("bundle");
        } else if (legacy) {
          const item = stored.find((s) => s.id === legacy);
          if (item) {
            if (item.kind === "scene") {
              setSceneId(item.id);
              setSource("compose");
            } else if (item.kind === "robot") {
              setRobotId(item.id);
              setSource("compose");
            } else {
              setBundleId(item.id);
              setSource("bundle");
            }
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const scenes = items.filter((i) => i.kind === "scene");
  const robots = items.filter((i) => i.kind === "robot");
  const bundles = items.filter((i) => i.kind === "bundle");

  const toPrepare = (list: AssetItem[]) =>
    list.map((i) => ({
      id: i.id,
      name: i.name,
      entry: i.entry,
      builtin: i.builtin,
      stats: i.stats,
    }));

  const startSim = async () => {
    setPrepareError("");
    try {
      const resolve = async (item: AssetItem) => {
        if (item.files) return item.files;
        if (item.loadFiles) {
          const label = item.id === G1_ROBOT_ID ? "加载 G1 资产（约 35MB）" : "加载资产";
          setPrepareBusy(`${label}…`);
          return await item.loadFiles((loaded, total) => {
            setPrepareBusy(`${label} ${loaded}/${total}…`);
          });
        }
        return null;
      };

      if (source === "compose") {
        const scene = items.find((i) => i.id === sceneId && i.kind === "scene");
        const robot = items.find((i) => i.id === robotId && i.kind === "robot");
        if (!scene || !robot) return;
        const sceneFiles = await resolve(scene);
        const robotFiles = await resolve(robot);
        if (!sceneFiles || !robotFiles) throw new Error("资产加载失败");
        setPrepareBusy("组合场景…");
        const files = composeSceneRobot(sceneFiles, robotFiles);
        setActive({ files, name: `${scene.name} + ${robot.name}` });
      } else {
        const bundle = items.find((i) => i.id === bundleId && i.kind === "bundle");
        if (!bundle) return;
        const files = await resolve(bundle);
        if (!files) throw new Error("资产加载失败");
        setActive({ files, name: bundle.name });
      }
      setStarted(true);
    } catch (err) {
      setPrepareError(err instanceof Error ? err.message : String(err));
    } finally {
      setPrepareBusy("");
    }
  };

  const endSim = () => {
    setStarted(false);
    setActive(null);
  };

  const chooseRobot = (id: string) => {
    setRobotId(id);
    if (id === G1_ROBOT_ID && sceneId === BUILTIN_SCENE.id) {
      setSceneId(G1_SCENE_ID);
    }
  };

  const server = COMPUTE_PLANS.find((s) => s.id === serverId) ?? COMPUTE_PLANS[0];
  const realRobot = REAL_ROBOTS.find((r) => r.id === realRobotId) ?? REAL_ROBOTS[0];
  const realRate = server.pricePerHour + realRobot.pricePerHour + RUNTIME_FEE_PER_HOUR;

  const startReal = () => {
    setLease({
      server,
      robot: realRobot,
      image: imageTag,
      rate: realRate,
      startedAt: 0,
    });
    setRealPhase("provisioning");
  };

  const realReady = () => {
    setLease((prev) => (prev ? { ...prev, startedAt: Date.now() } : prev));
    setRealPhase("live");
  };

  const endReal = () => {
    setRealPhase("plan");
    setLease(null);
  };

  const changeMode = (next: RunMode) => {
    if (next === "real") endSim();
    else endReal();
    setMode(next);
  };

  const simRunning = mode === "sim" && started && !!active;
  const realLive = mode === "real" && realPhase === "live" && !!lease;
  const panelActive = mode === "sim" ? started : realLive;
  const sessionDevice =
    mode === "sim"
      ? TELEOP_SESSION.device
      : realLive && lease
        ? lease.robot.id
        : "—";

  const headText =
    mode === "sim"
      ? simRunning
        ? `${active?.name} · MuJoCo WASM`
        : "选择场景与机器人并确认后启动会话"
      : realPhase === "plan"
        ? "选择 B 端算力、机器人与镜像，确认计费后启动"
        : realPhase === "provisioning"
          ? "正在准备租赁环境…"
          : `已租赁 ${lease?.robot.id} · ${lease?.robot.scene}`;

  return (
    <div className="page page-fill">
      <div className="page-head">
        <h1>遥操</h1>
        <p>{headText}</p>
        <div className="sp">
          <ModeSwitch value={mode} onChange={changeMode} />
          {simRunning && (
            <button className="btn danger" onClick={endSim}>
              结束会话
            </button>
          )}
          <Link className="btn" href="/dev/gamepad">
            手柄调试
          </Link>
          <span className="chip">
            <span className="dot" style={{ color: "var(--muted)" }} />
            {simRunning
              ? `会话 ${TELEOP_SESSION.id}`
              : realLive && lease
                ? `租赁 ${lease.robot.id}`
                : "未创建会话"}
          </span>
          <span
            className={
              mode === "sim"
                ? simRunning
                  ? "chip ok"
                  : "chip"
                : realPhase === "live"
                  ? "chip ok"
                  : realPhase === "provisioning"
                    ? "chip warn"
                    : "chip"
            }
          >
            <span className="dot" />
            {mode === "sim"
              ? simRunning
                ? "仿真运行中"
                : "待启动"
              : realPhase === "live"
                ? "租赁中"
                : realPhase === "provisioning"
                  ? "准备中"
                  : "未租赁"}
          </span>
        </div>
      </div>

      <div className="teleop">
        <div className="teleop-main">
          {mode === "sim" ? (
            simRunning && active ? (
              <div className="cam-grid">
                <SimStage asset={active.files} name={active.name} />
              </div>
            ) : (
              <SimPrepare
                source={source}
                scenes={toPrepare(scenes)}
                robots={toPrepare(robots)}
                bundles={toPrepare(bundles)}
                sceneId={sceneId}
                robotId={robotId}
                bundleId={bundleId}
                onSource={(next) => {
                  setSource(next);
                  setPrepareError("");
                }}
                onScene={setSceneId}
                onRobot={chooseRobot}
                onBundle={setBundleId}
                onStart={() => {
                  void startSim();
                }}
                error={prepareError}
                busy={prepareBusy}
              />
            )
          ) : realPhase === "plan" ? (
            <RealRental
              serverId={serverId}
              robotId={realRobotId}
              imageTag={imageTag}
              agreed={agreed}
              onServer={setServerId}
              onRobot={setRealRobotId}
              onImage={setImageTag}
              onAgree={setAgreed}
              onStart={startReal}
            />
          ) : realPhase === "provisioning" && lease ? (
            <RealProvisioning
              server={lease.server}
              robot={lease.robot}
              imageTag={lease.image}
              rate={lease.rate}
              onReady={realReady}
              onCancel={endReal}
            />
          ) : realLive && lease ? (
            <div className="stage-area">
              <LeaseBanner lease={lease} onEnd={endReal} />
              <div className="cam-grid">
                {REAL_CAMERAS.map((cam) => (
                  <CameraPanel
                    key={cam.id}
                    cam={cam}
                    transport="webrtc"
                    hint="真机媒体面由 B 端提供"
                    status="媒体面连接中"
                  />
                ))}
              </div>
            </div>
          ) : null}

          <EventLog mode={mode} active={panelActive} device={sessionDevice} />
        </div>

        <aside className="teleop-aside">
          <TelemetryPanel mode={mode} active={panelActive} />
          <ControlPanel mode={mode} active={panelActive} />
          <SessionPanel active={panelActive} device={sessionDevice} />
        </aside>
      </div>
    </div>
  );
}