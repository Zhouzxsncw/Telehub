"use client";

import { useEffect, useRef, useState } from "react";
import SimPrepare, { type PrepareSource } from "@/components/sim/SimPrepare";
import { createIntentReader } from "@/lib/input/intent";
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
  G1_SCENE_MJB_URL,
  G1_SCENE_NAME,
  G1_SCENE_STATS,
  G1_SCENE_XML,
  loadG1RobotFiles,
} from "@/lib/sim/g1";
import { listStoredAssets, type AssetKind, type AssetStats } from "@/lib/sim/store";
import { startCmdLoop } from "@/lib/teleop/loop";
import { teleop, useTeleop } from "@/lib/teleop/store";
import { LocalTransport, type LocalProgress, type LocalSource } from "@/lib/teleop/transport/local";
import EventLog from "./EventLog";
import FsmBar from "./FsmBar";
import Hud from "./Hud";
import LinkBar from "./LinkBar";
import LocoPanel from "./LocoPanel";
import MotionPanel from "./MotionPanel";
import SessionPanel from "./SessionPanel";
import TelemetryPanel from "./TelemetryPanel";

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

const defaultItems = (): AssetItem[] => [
  {
    id: G1_SCENE_ID,
    name: G1_SCENE_NAME,
    entry: G1_SCENE_ENTRY,
    files: fileMapFromXml(G1_SCENE_XML, G1_SCENE_ENTRY),
    kind: "scene",
    builtin: true,
    stats: G1_SCENE_STATS,
  },
  {
    id: G1_ROBOT_ID,
    name: G1_ROBOT_NAME,
    entry: G1_ROBOT_ENTRY,
    kind: "robot",
    builtin: true,
    stats: G1_ROBOT_STATS,
    loadFiles: loadG1RobotFiles,
  },
  {
    id: BUILTIN_SCENE.id,
    name: BUILTIN_SCENE.name,
    entry: BUILTIN_SCENE.entry,
    files: fileMapFromXml(BUILTIN_SCENE.xml, BUILTIN_SCENE.entry),
    kind: "scene",
    builtin: true,
    stats: BUILTIN_SCENE.stats,
  },
  {
    id: BUILTIN_ROBOT.id,
    name: BUILTIN_ROBOT.name,
    entry: BUILTIN_ROBOT.entry,
    files: fileMapFromXml(BUILTIN_ROBOT.xml, BUILTIN_ROBOT.entry),
    kind: "robot",
    builtin: true,
    stats: BUILTIN_ROBOT.stats,
  },
];

export default function PracticeRoute({
  readOnly = false,
  onBack,
}: {
  readOnly?: boolean;
  onBack: () => void;
}) {
  const store = useTeleop();
  const [items, setItems] = useState<AssetItem[]>(defaultItems);
  const [source, setSource] = useState<PrepareSource>("compose");
  const [sceneId, setSceneId] = useState(G1_SCENE_ID);
  const [robotId, setRobotId] = useState(G1_ROBOT_ID);
  const [bundleId, setBundleId] = useState("");
  const [prepareError, setPrepareError] = useState("");
  const [prepareBusy, setPrepareBusy] = useState("");
  const [bootProgress, setBootProgress] = useState("正在初始化 MuJoCo WASM…");
  const [active, setActive] = useState<{ source: LocalSource; name: string } | null>(null);
  const [swapped, setSwapped] = useState(false);
  const [simLatency, setSimLatency] = useState(0);
  const [endedSummary, setEndedSummary] = useState<{ durationS: number; estops: number } | null>(null);

  const egoRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const transportRef = useRef<LocalTransport | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const s = params.get("scene");
    const r = params.get("robot");
    const b = params.get("bundle");
    if (s) {
      setSource("compose");
      setSceneId(s);
    }
    if (r) {
      setSource("compose");
      setRobotId(r);
    }
    if (b) {
      setSource("bundle");
      setBundleId(b);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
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
        setItems([...defaultItems(), ...stored]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let stopLoop: (() => void) | null = null;
    let unsubMsg: (() => void) | null = null;
    let observer: ResizeObserver | null = null;

    setBootProgress("正在初始化 MuJoCo WASM…");
    const formatProgress = (p: LocalProgress) => {
      if (p.phase === "downloading") {
        if (p.total && p.total > 0 && p.loaded !== undefined) {
          const pct = Math.min(100, Math.round((p.loaded / p.total) * 100));
          return `正在下载仿真资产… ${pct}%`;
        }
        return "正在下载仿真资产…";
      }
      if (p.phase === "compiling") return "正在加载物理模型…";
      return "正在准备渲染场景…";
    };

    const transport = new LocalTransport(active.source, active.name, (p) => {
      if (!cancelled) setBootProgress(formatProgress(p));
    });
    transportRef.current = transport;
    teleop.reset(true);
    teleop.set({
      route: "practice",
      session: { id: transport.sessionId, state: "allocating", since: Date.now() },
    });
    teleop.setTransport(transport);

    transport
      .connect()
      .then((ack) => {
        if (cancelled) {
          transport.close();
          return;
        }
        if (egoRef.current) transport.attachCanvas(egoRef.current, "ego");
        if (sceneRef.current) transport.attachCanvas(sceneRef.current, "scene");
        transport.setSimulatedLatency(simLatency);

        observer = new ResizeObserver(() => transport.resize());
        if (stageRef.current) observer.observe(stageRef.current);

        teleop.applyHello(ack);
        teleop.set({ session: { id: transport.sessionId, state: "ready", since: Date.now() } });
        teleop.log("info", "browser", `练手沙盒就绪：${active.name}（运动学近似，不代表真机动力学）`);

        unsubMsg = transport.onMessage((m) => teleop.handleServerMessage(m));
        const reader = createIntentReader({ limits: ack.loco.limits, dpadControlsArm: true });
        stopLoop = startCmdLoop(transport, reader);
      })
      .catch((err) => {
        if (!cancelled) {
          setPrepareError(err instanceof Error ? err.message : String(err));
          setActive(null);
        }
      });

    return () => {
      cancelled = true;
      stopLoop?.();
      unsubMsg?.();
      observer?.disconnect();
      transport.close();
      transportRef.current = null;
      teleop.setTransport(null);
      teleop.reset(true);
    };
  }, [active]);

  const startPractice = async () => {
    setPrepareError("");
    setEndedSummary(null);
    try {
      const resolve = async (item: AssetItem) => {
        if (item.files) return item.files;
        if (item.loadFiles) {
          const label = item.id === G1_ROBOT_ID ? "加载 G1 资产（约 35MB）" : "加载资产";
          setPrepareBusy(`${label}…`);
          return await item.loadFiles((loaded, total) => setPrepareBusy(`${label} ${loaded}/${total}…`));
        }
        return null;
      };
      if (source === "compose") {
        const scene = items.find((i) => i.id === sceneId && i.kind === "scene");
        const robot = items.find((i) => i.id === robotId && i.kind === "robot");
        if (!scene || !robot) return;
        if (scene.id === G1_SCENE_ID && robot.id === G1_ROBOT_ID) {
          setActive({
            source: { kind: "mjb", url: G1_SCENE_MJB_URL },
            name: `${scene.name} + ${robot.name}`,
          });
          return;
        }
        const sf = await resolve(scene);
        const rf = await resolve(robot);
        if (!sf || !rf) throw new Error("资产加载失败");
        setPrepareBusy("组合场景…");
        setActive({
          source: { kind: "files", files: composeSceneRobot(sf, rf) },
          name: `${scene.name} + ${robot.name}`,
        });
      } else {
        const bundle = items.find((i) => i.id === bundleId && i.kind === "bundle");
        if (!bundle) return;
        const bf = await resolve(bundle);
        if (!bf) throw new Error("资产加载失败");
        setActive({ source: { kind: "files", files: bf }, name: bundle.name });
      }
    } catch (err) {
      setPrepareError(err instanceof Error ? err.message : String(err));
    } finally {
      setPrepareBusy("");
    }
  };

  const endPractice = () => {
    const s = teleop.get();
    const durationS = s.stats.startedAt ? Math.round((Date.now() - s.stats.startedAt) / 1000) : 0;
    setEndedSummary({ durationS, estops: s.stats.estopCount });
    setActive(null);
  };

  const toPrepare = (list: AssetItem[]) =>
    list.map((i) => ({ id: i.id, name: i.name, entry: i.entry, builtin: i.builtin, stats: i.stats }));

  if (endedSummary && !active) {
    return (
      <section className="panel">
        <div className="panel-head">练手会话已结束</div>
        <div className="panel-body">
          <div className="kv" style={{ maxWidth: 320 }}>
            <span>本次时长</span>
            <b className="mono">{endedSummary.durationS} s</b>
            <span>急停次数</span>
            <b className="mono">{endedSummary.estops}</b>
          </div>
          <div className="form-actions" style={{ marginTop: 14 }}>
            <button type="button" className="btn" onClick={onBack}>
              返回路线选择
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setEndedSummary(null);
                void startPractice();
              }}
            >
              再来一次
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!active) {
    return (
      <SimPrepare
        source={source}
        scenes={toPrepare(items.filter((i) => i.kind === "scene"))}
        robots={toPrepare(items.filter((i) => i.kind === "robot"))}
        bundles={toPrepare(items.filter((i) => i.kind === "bundle"))}
        sceneId={sceneId}
        robotId={robotId}
        bundleId={bundleId}
        onSource={(next) => {
          setSource(next);
          setPrepareError("");
        }}
        onScene={setSceneId}
        onRobot={setRobotId}
        onBundle={setBundleId}
        onStart={() => void startPractice()}
        error={prepareError}
        busy={prepareBusy}
      />
    );
  }

  return (
    <>
      <LinkBar />
      <div className="teleop">
        <div className="teleop-main">
          <div className="practice-bar">
            <span className="prepare-note" style={{ margin: 0 }}>
              运动学近似 · <b>RT/Shift + WASD</b> 行走、<b>Q/E</b> 转向 ·{" "}
              <b>十字键 / 方向键 ↑↓←→</b> 控右手肘上下左右 · <b>B/Space</b> 挥手 · <b>LB+RB/Esc</b>{" "}
              急停
            </span>
            <div className="seg" style={{ width: "auto" }}>
              {[0, 100, 200].map((ms) => (
                <button
                  key={ms}
                  type="button"
                  className={simLatency === ms ? "active" : ""}
                  onClick={() => {
                    setSimLatency(ms);
                    transportRef.current?.setSimulatedLatency(ms);
                  }}
                >
                  模拟延迟 {ms}ms
                </button>
              ))}
            </div>
          </div>

          <div className="media-stage" ref={stageRef}>
            <div
              className={`media-slot ${swapped ? "pip" : "main"}`}
              onClick={swapped ? () => setSwapped(false) : undefined}
            >
              <canvas ref={egoRef} className="sim-canvas" />
              <div className="cam-label">
                <span className="dot" />
                第一人称 · ego (WASM)
              </div>
            </div>
            <div
              className={`media-slot ${swapped ? "main" : "pip"}`}
              onClick={!swapped ? () => setSwapped(true) : undefined}
            >
              <canvas ref={sceneRef} className="sim-canvas" />
              <div className="cam-label">
                <span className="dot" />
                第三视角 · scene (WASM)
              </div>
              {!swapped && <span className="pip-hint">点击互换</span>}
            </div>
            <Hud backendLabel="WASM 练手" />
            {store.session.state === "allocating" && (
              <div className="sim-cover">
                <span>{bootProgress}</span>
              </div>
            )}
          </div>

          <EventLog />
        </div>

        <aside className="teleop-aside">
          <LocoPanel readOnly={readOnly} />
          <MotionPanel readOnly={readOnly} />
          <FsmBar readOnly={readOnly} />
          <TelemetryPanel />
          <SessionPanel readOnly={readOnly} onEnd={endPractice} />
        </aside>
      </div>
    </>
  );
}
