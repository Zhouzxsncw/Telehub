"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { createIntentReader } from "@/lib/input/intent";
import { inputSampler } from "@/lib/input/sampler";
import { BUILTIN_ROBOT, BUILTIN_SCENE } from "@/lib/sim/builtin";
import { listStoredAssets, type StoredAsset } from "@/lib/sim/store";
import { BUILTIN_G1_ONNX_URL } from "@/lib/wasm-sim/onnxPolicy";
import {
  deleteLocalPolicy,
  listLocalPolicies,
  parseLocalOnnxUpload,
  type LocalOnnxPolicyRecord,
} from "@/lib/wasm-sim/policyStore";
import {
  armJoints,
  type ArmMotor,
  type ArmSide,
  type PolicyCapabilities,
  type RobotModel,
  type SimCommand,
  type SimEvent,
  type SimFrame,
  type StoredScenePayload,
  type VisualGeom,
} from "@/lib/wasm-sim/protocol";
import "./wasm-simulator.css";

export type ViewportFrame = Pick<SimFrame, "transforms" | "pelvisX" | "pelvisY" | "pelvisHeight" | "headingDegrees">;

type SceneData = Extract<SimEvent, { type: "ready" }>;

const armJointLabels = [
  "肩俯仰",
  "肩侧摆",
  "肩偏航",
  "肘关节",
  "腕滚转",
  "腕俯仰",
  "腕偏航",
];

const BUILTIN_POLICY_ID = "__builtin_g1_velocity__";
const LOCAL_PD_ID = "__local_pd__";

function createPrimitive({ kind, size: [x, y, z] }: VisualGeom): THREE.BufferGeometry {
  switch (kind) {
    case "plane":
      return new THREE.PlaneGeometry(x > 0 ? 2 * x : 100, y > 0 ? 2 * y : 100);
    case "box":
      return new THREE.BoxGeometry(2 * x, 2 * y, 2 * z);
    case "sphere":
      return new THREE.SphereGeometry(x, 24, 16);
    case "ellipsoid":
      return new THREE.SphereGeometry(1, 24, 16).scale(x, y, z);
    case "cylinder":
      return new THREE.CylinderGeometry(x, x, 2 * y, 24).rotateX(Math.PI / 2);
    case "capsule":
      return new THREE.CapsuleGeometry(x, 2 * y, 8, 24).rotateX(Math.PI / 2);
    default:
      throw new Error(`Invalid primitive geom kind: ${kind}`);
  }
}

export function WasmViewport({
  scene,
  sceneGeneration,
  robotModel,
  frameRef,
  follow,
}: {
  scene: Pick<SceneData, "geoms" | "meshes">;
  sceneGeneration: number;
  robotModel: RobotModel;
  frameRef: RefObject<ViewportFrame | null>;
  follow: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(follow);
  followRef.current = follow;
  const [webglError, setWebglError] = useState("");

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    setWebglError("");

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setWebglError("当前浏览器无法创建 WebGL 视图。");
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.65));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.innerHTML = "";
    host.appendChild(renderer.domElement);

    const threeScene = new THREE.Scene();
    threeScene.background = new THREE.Color("#e6ebf0");

    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    const camera = new THREE.PerspectiveCamera(38, width / height, 0.02, 100);
    camera.up.set(0, 0, 1);
    if (robotModel === "h1") {
      camera.position.set(3.5, -2.8, 2.2);
    } else {
      camera.position.set(2.65, -2.12, 1.78);
    }

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0.22, 0, robotModel === "h1" ? 0.95 : 0.56);
    controls.minDistance = 0.08;
    controls.maxDistance = 30;
    controls.maxPolarAngle = Math.PI;
    controls.enableDamping = true;
    controls.update();

    const hemi = new THREE.HemisphereLight("#f2f6ff", "#8493a2", 2.1);
    threeScene.add(hemi);

    const dirMain = new THREE.DirectionalLight("#ffffff", 3.2);
    dirMain.position.set(3, -2, 5);
    dirMain.castShadow = true;
    dirMain.shadow.mapSize.set(1024, 1024);
    dirMain.shadow.camera.left = -2;
    dirMain.shadow.camera.right = 2;
    dirMain.shadow.camera.top = 2;
    dirMain.shadow.camera.bottom = -2;
    dirMain.shadow.normalBias = 0.02;
    threeScene.add(dirMain);

    const dirFill = new THREE.DirectionalLight("#ffffff", 1.4);
    dirFill.position.set(-2, 3, 2.5);
    threeScene.add(dirFill);

    const meshGeometries = scene.meshes.map(({ positions, triangles }) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geo.setIndex(new THREE.BufferAttribute(triangles, 1));
      geo.computeVertexNormals();
      return geo;
    });

    const disposableGeometries: THREE.BufferGeometry[] = [...meshGeometries];
    const disposableMaterials: THREE.Material[] = [];
    const meshes: THREE.Mesh[] = [];

    for (const geom of scene.geoms) {
      let geometry: THREE.BufferGeometry;
      if (geom.kind === "mesh") {
        geometry = meshGeometries[geom.mesh];
      } else {
        geometry = createPrimitive(geom);
        disposableGeometries.push(geometry);
      }
      const [r, g, b, a] = geom.rgba;
      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace),
        roughness: 0.44,
        metalness: 0.16,
        transparent: a < 1,
        opacity: a,
      });
      disposableMaterials.push(material);

      const mesh = new THREE.Mesh(geometry, material);
      mesh.visible = false;
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = geom.kind !== "plane";
      mesh.receiveShadow = true;
      threeScene.add(mesh);
      meshes.push(mesh);
    }

    const localBoxes = meshes.map((mesh) => {
      mesh.geometry.computeBoundingBox();
      return mesh.geometry.boundingBox!;
    });
    let framed = false;
    const frameToScene = () => {
      const bounds = new THREE.Box3();
      const transformed = new THREE.Box3();
      for (let i = 0; i < meshes.length; i++) {
        // 无限地面 plane 会把包围盒撑到上百米，取景只认真实几何
        if (scene.geoms[i].kind === "plane") continue;
        bounds.union(transformed.copy(localBoxes[i]).applyMatrix4(meshes[i].matrix));
      }
      if (bounds.isEmpty()) return;
      const radius = bounds.getSize(new THREE.Vector3()).length() / 2;
      // 小场景沿用手工调好的近景机位
      if (radius <= 2.5) return;
      const center = bounds.getCenter(new THREE.Vector3());
      controls.target.set(center.x, center.y, Math.min(center.z, 1.2));
      camera.position
        .copy(controls.target)
        .addScaledVector(new THREE.Vector3(0.42, -0.62, 0.66).normalize(), radius * 2.2);
      controls.maxDistance = radius * 4;
      controls.update();
    };

    const resize = () => {
      const w = Math.max(1, host.clientWidth);
      const h = Math.max(1, host.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    resize();

    const observer = new ResizeObserver(resize);
    observer.observe(host);

    let rafId = 0;
    let lastTransforms: Float32Array | null = null;
    const chaseAim = new THREE.Vector3();
    const chasePos = new THREE.Vector3();

    const renderLoop = () => {
      rafId = window.requestAnimationFrame(renderLoop);
      const t = frameRef.current?.transforms;
      if (t && t.length === meshes.length * 12 && t !== lastTransforms) {
        lastTransforms = t;
        for (let i = 0; i < meshes.length; i++) {
          const mesh = meshes[i];
          const n = i * 12;
          mesh.matrix.set(
            t[n + 3],
            t[n + 4],
            t[n + 5],
            t[n],
            t[n + 6],
            t[n + 7],
            t[n + 8],
            t[n + 1],
            t[n + 9],
            t[n + 10],
            t[n + 11],
            t[n + 2],
            0,
            0,
            0,
            1,
          );
          mesh.matrixWorldNeedsUpdate = true;
          mesh.visible = true;
        }
        if (!framed) {
          framed = true;
          frameToScene();
        }
      }
      controls.enabled = !followRef.current;
      const f = frameRef.current;
      if (followRef.current && f) {
        const yaw = (f.headingDegrees * Math.PI) / 180;
        chaseAim.set(f.pelvisX, f.pelvisY, f.pelvisHeight + 0.3);
        chasePos.set(
          chaseAim.x - Math.cos(yaw) * 2.6,
          chaseAim.y - Math.sin(yaw) * 2.6,
          chaseAim.z + 1.15,
        );
        controls.target.lerp(chaseAim, 0.14);
        camera.position.lerp(chasePos, 0.14);
      }
      controls.update();
      renderer.render(threeScene, camera);
    };
    rafId = window.requestAnimationFrame(renderLoop);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
      controls.dispose();
      for (const geo of disposableGeometries) geo.dispose();
      for (const mat of disposableMaterials) mat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, [scene, sceneGeneration, robotModel, frameRef]);

  return (
    <>
      <div ref={hostRef} className="wasm-sim-canvas-host" />
      {webglError && (
        <div className="wasm-sim-overlay" role="alert">
          <strong>WebGL 初始化失败</strong>
          <span>{webglError}</span>
        </div>
      )}
    </>
  );
}

export default function WasmSimulator({ onBack }: { onBack?: () => void }) {
  const worker = useRef<Worker | null>(null);
  const pending = useRef<Worker | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const policyFileInput = useRef<HTMLInputElement | null>(null);
  const sceneFile = useRef<File | null>(null);
  const storedSceneRef = useRef<StoredScenePayload | null>(null);
  const viewport = useRef<HTMLElement | null>(null);
  const frame = useRef<SimFrame | null>(null);
  const shouldRun = useRef(true);

  const [scene, setScene] = useState<SceneData | null>(null);
  const [status, setStatus] = useState<SimFrame | null>(null);
  const [error, setError] = useState("");
  const [policyError, setPolicyError] = useState("");
  const [loading, setLoading] = useState(true);
  const [sceneName, setSceneName] = useState("默认 G1");
  const [sceneGeneration, setSceneGeneration] = useState(0);
  const [robotModel, setRobotModel] = useState<RobotModel>("g1-full");

  const [storedAssets, setStoredAssets] = useState<StoredAsset[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState("");

  const [localPolicies, setLocalPolicies] = useState<LocalOnnxPolicyRecord[]>([]);
  const [selectedPolicyId, setSelectedPolicyId] = useState<string>(BUILTIN_POLICY_ID);

  const [directKeyboard, setDirectKeyboard] = useState(true);
  const [followCam, setFollowCam] = useState(false);
  const [caps, setCaps] = useState<PolicyCapabilities | null>(null);
  const [heightPick, setHeightPick] = useState<string | null>(null);
  const [speedSet, setSpeedSet] = useState({ vx: 0.65, vy: 0.25, wz: 0.5 });
  const [applied, setApplied] = useState({ vx: 0.65, vy: 0.25, wz: 0.5 });
  const [flash, setFlash] = useState(false);
  const capsRef = useRef<PolicyCapabilities | null>(null);
  capsRef.current = caps;
  const appliedRef = useRef(applied);
  appliedRef.current = applied;
  const [inputHud, setInputHud] = useState<{
    padConnected: boolean;
    deadman: boolean;
    vx: number;
    vy: number;
    wz: number;
  }>({ padConnected: false, deadman: false, vx: 0, vy: 0, wz: 0 });

  const armSelection = useRef<{ side: ArmSide; joint: number }>({ side: "left", joint: 0 });
  const [selectedArm, setSelectedArm] = useState(armSelection.current);

  const command = useCallback((message: SimCommand) => {
    worker.current?.postMessage(message);
  }, []);

  const applySpeed = useCallback(() => {
    const cap = capsRef.current;
    const mag = (v: number, r: [number, number]) =>
      Math.min(Math.max(0, r[1]), Math.abs(Number.isFinite(v) ? v : 0));
    const next = {
      vx: mag(speedSet.vx, cap?.velRanges.x ?? [-0.5, 1.0]),
      vy: mag(speedSet.vy, cap?.velRanges.y ?? [-0.3, 0.3]),
      wz: mag(speedSet.wz, cap?.velRanges.yaw ?? [-0.6, 0.6]),
    };
    setApplied(next);
    setSpeedSet(next);
    setFlash(true);
  }, [speedSet]);

  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(false), 900);
    return () => window.clearTimeout(t);
  }, [flash]);

  const applyPolicySelection = useCallback(
    (policyId: string, policiesList: LocalOnnxPolicyRecord[]) => {
      setPolicyError("");
      setSelectedPolicyId(policyId);
      if (policyId === LOCAL_PD_ID) {
        command({ type: "policy-load", mode: "pd" });
        return;
      }
      if (policyId === BUILTIN_POLICY_ID) {
        command({
          type: "policy-load",
          mode: "onnx",
          policyUrl: BUILTIN_G1_ONNX_URL,
          policyName: "内置 G1 速度策略 (ONNX 29-DoF)",
        });
        return;
      }
      const found = policiesList.find((p) => p.id === policyId);
      if (!found) return;
      const copy = found.modelBytes.slice().buffer;
      worker.current?.postMessage(
        {
          type: "policy-load",
          mode: "onnx",
          modelBytes: copy,
          configText: found.configText,
          policyName: found.name,
        } satisfies SimCommand,
        [copy],
      );
    },
    [command],
  );

  const load = useCallback(
    (
      file: File | null,
      model: RobotModel = "g1-full",
      stored?: { name: string; payload: StoredScenePayload } | null,
    ) => {
      pending.current?.terminate();
      const instance = new Worker(new URL("@/lib/wasm-sim/g1.worker.ts", import.meta.url), {
        type: "module",
      });
      pending.current = instance;
      setLoading(true);
      setError("");
      setPolicyError("");
      let candidate: SceneData | null = null;
      let lastUpdate = -Infinity;

      const fail = (message: string) => {
        if (pending.current === instance) {
          instance.terminate();
          pending.current = null;
          setLoading(false);
          setError(message);
        } else if (worker.current === instance) {
          instance.terminate();
          worker.current = null;
          setScene(null);
          setStatus(null);
          setError(message);
        }
      };

      instance.onmessage = ({ data }: MessageEvent<SimEvent>) => {
        if (pending.current !== instance && worker.current !== instance) return;
        if (data.type === "policy-capabilities") {
          setCaps(data.capabilities);
          setHeightPick(null);
        } else if (data.type === "policy-error") {
          setPolicyError(data.message);
        } else if (data.type === "error") {
          fail(data.message);
        } else if (data.type === "ready") {
          candidate = data;
        } else if (data.type === "frame") {
          if (pending.current === instance && candidate) {
            worker.current?.terminate();
            worker.current = instance;
            pending.current = null;
            frame.current = data.frame;
            setScene(candidate);
            setSceneGeneration((generation) => generation + 1);
            setSceneName(
              stored?.name ??
                file?.name ??
                (model === "go2" ? "默认 Go2" : model === "h1" ? "默认 H1" : "默认 G1"),
            );
            sceneFile.current = file;
            storedSceneRef.current = stored?.payload ?? null;
            setRobotModel(model);
            setSelectedPolicyId(candidate.g1 ? BUILTIN_POLICY_ID : LOCAL_PD_ID);
            setCaps(null);
            setHeightPick(null);
            setStatus(data.frame);
            setLoading(false);
            instance.postMessage({
              type: "run",
              running: shouldRun.current && !document.hidden,
            } satisfies SimCommand);
            return;
          }
          const previous = frame.current;
          frame.current = data.frame;
          const now = performance.now();
          if (
            !previous ||
            now - lastUpdate > 100 ||
            previous.harness !== data.frame.harness ||
            previous.running !== data.frame.running ||
            previous.policyMode !== data.frame.policyMode ||
            previous.policyState !== data.frame.policyState ||
            data.frame.time < previous.time
          ) {
            setStatus(data.frame);
            lastUpdate = now;
          }
        }
      };
      instance.onerror = (event) => fail(event.message || "仿真 Worker 意外停止。");

      const clonedStored = stored
        ? {
            entry: stored.payload.entry,
            files: stored.payload.files.map((f) => ({ path: f.path, data: f.data.slice() })),
          }
        : null;

      instance.postMessage({
        type: "load",
        file,
        robotModel: model,
        storedScene: clonedStored,
        autoLoadBuiltinOnnx: model === "g1-full" || model === "g1-body",
      } satisfies SimCommand);
    },
    [],
  );

  // Initial load: read IndexedDB stored assets, local ONNX policies, and optional ?asset=<id>
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      listStoredAssets().catch(() => [] as StoredAsset[]),
      listLocalPolicies().catch(() => [] as LocalOnnxPolicyRecord[]),
    ]).then(([assets, policies]) => {
      if (cancelled) return;
      setStoredAssets(assets);
      setLocalPolicies(policies);

      const params = new URLSearchParams(window.location.search);
      const assetId = params.get("asset");
      const builtinParam = params.get("builtin");
      const modelParam = params.get("model");
      const validModels: RobotModel[] = ["g1-full", "g1-body", "go2", "h1"];
      const initialModel: RobotModel = validModels.includes(modelParam as RobotModel)
        ? (modelParam as RobotModel)
        : "g1-full";

      const matched = assetId ? assets.find((a) => a.id === assetId) : undefined;
      if (matched) {
        setSelectedAssetId(matched.id);
        load(null, initialModel, {
          name: `资产库 · ${matched.name}`,
          payload: { entry: matched.entry, files: matched.files },
        });
      } else if (builtinParam === BUILTIN_ROBOT.id) {
        setSelectedAssetId(BUILTIN_ROBOT.id);
        load(null, initialModel, {
          name: `内置 · ${BUILTIN_ROBOT.name}`,
          payload: {
            entry: BUILTIN_ROBOT.entry,
            files: [{ path: BUILTIN_ROBOT.entry, data: new TextEncoder().encode(BUILTIN_ROBOT.xml) }],
          },
        });
      } else if (builtinParam === BUILTIN_SCENE.id) {
        setSelectedAssetId(BUILTIN_SCENE.id);
        load(null, initialModel, {
          name: `内置 · ${BUILTIN_SCENE.name}`,
          payload: {
            entry: BUILTIN_SCENE.entry,
            files: [{ path: BUILTIN_SCENE.entry, data: new TextEncoder().encode(BUILTIN_SCENE.xml) }],
          },
        });
      } else {
        load(null, initialModel);
      }
    });

    const syncVisibility = () =>
      worker.current?.postMessage({
        type: "run",
        running: shouldRun.current && !document.hidden,
      } satisfies SimCommand);
    document.addEventListener("visibilitychange", syncVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", syncVisibility);
      worker.current?.terminate();
      pending.current?.terminate();
      worker.current = null;
      pending.current = null;
    };
  }, [load]);

  const canControl = Boolean(scene && status);
  const policyReady = status?.policyMode === "onnx" && status.policyState === "ready";
  const canDrive = Boolean(policyReady && status?.running && !status.harness);
  const canControlArms = Boolean(scene?.g1 && policyReady && status?.running);
  const stateLabel =
    !scene && error ? "加载失败" : !status ? "加载中" : status.running ? "运行中" : "已暂停";
  const robotLabel =
    robotModel === "go2" ? "Unitree Go2" : robotModel === "h1" ? "Unitree H1" : "Unitree G1";
  const activeMotor: ArmMotor = `${selectedArm.side}_${armJoints[selectedArm.joint]}`;
  const armState = status?.arms[activeMotor];

  // Unified lib/input/ (Xbox gamepad RT deadman + keyboard) velocity loop @ 50 Hz
  useEffect(() => {
    if (!canControl) return;
    inputSampler.start();
    const reader = createIntentReader({
      limits: { vx: 1.0, vy: 0.3, wz: 0.6, ax: 1.0, awz: 1.5, maxSpeed: 1.0 },
      profile: "safe",
    });

    const offEstop = inputSampler.onGlobalEstop(() => {
      command({ type: "vel-cmd", vx: 0, vy: 0, wz: 0 });
      command({ type: "reset" });
    });

    let lastVx = 0;
    let lastVy = 0;
    let lastWz = 0;
    let hudTick = 0;

    const interval = window.setInterval(() => {
      const snap = inputSampler.getSnapshot();
      const padConnected = Boolean(snap.pad?.connected);
      const intent = reader.read(snap, performance.now());

      let vx = 0;
      let vy = 0;
      let wz = 0;

      const cap = capsRef.current;
      const rx = cap?.velRanges.x ?? [-0.5, 1.0];
      const ry = cap?.velRanges.y ?? [-0.3, 0.3];
      const rw = cap?.velRanges.yaw ?? [-0.6, 0.6];
      const clamp = (v: number, r: [number, number]) => Math.min(r[1], Math.max(r[0], v));
      const lim = appliedRef.current;

      if (canDrive) {
        if (intent.deadman) {
          vx = clamp(intent.loco.vx * (intent.loco.vx >= 0 ? lim.vx : Math.min(lim.vx, -rx[0])), rx);
          vy = clamp(intent.loco.vy * (intent.loco.vy >= 0 ? lim.vy : Math.min(lim.vy, -ry[0])), ry);
          wz = clamp(intent.loco.wz * (intent.loco.wz >= 0 ? lim.wz : Math.min(lim.wz, -rw[0])), rw);
        } else if (directKeyboard && !padConnected && !snap.focusLost) {
          const keys = snap.keys;
          const fwd =
            (keys.has("w") || keys.has("arrowup") ? 1 : 0) -
            (keys.has("s") || keys.has("arrowdown") ? 1 : 0);
          const lat = (keys.has("a") ? 1 : 0) - (keys.has("d") ? 1 : 0);
          const yaw =
            (keys.has("q") || keys.has("arrowleft") ? 1 : 0) -
            (keys.has("e") || keys.has("arrowright") ? 1 : 0);
          vx = clamp(fwd * (fwd > 0 ? lim.vx : Math.min(lim.vx, -rx[0])), rx);
          vy = clamp(lat * (lat > 0 ? lim.vy : Math.min(lim.vy, -ry[0])), ry);
          wz = clamp(yaw * (yaw > 0 ? lim.wz : Math.min(lim.wz, -rw[0])), rw);
        }
      }

      if (intent.events.includes("estop")) {
        vx = 0;
        vy = 0;
        wz = 0;
        command({ type: "reset" });
      }

      if (
        Math.abs(vx - lastVx) > 1e-3 ||
        Math.abs(vy - lastVy) > 1e-3 ||
        Math.abs(wz - lastWz) > 1e-3
      ) {
        lastVx = vx;
        lastVy = vy;
        lastWz = wz;
        command({ type: "vel-cmd", vx, vy, wz });
      }

      hudTick += 1;
      if (hudTick >= 5) {
        hudTick = 0;
        setInputHud({ padConnected, deadman: intent.deadman, vx, vy, wz });
      }
    }, 20);

    return () => {
      window.clearInterval(interval);
      offEstop();
      inputSampler.stop();
      command({ type: "vel-cmd", vx: 0, vy: 0, wz: 0 });
    };
  }, [canControl, canDrive, directKeyboard, command]);

  // Arm joint keyboard fine-tuning (1-7, J/L, [/] or 0 to center)
  useEffect(() => {
    if (!canControlArms) return;
    const pressed = new Set<string>();
    const jointKeys = armJoints.map((_, index) => String(index + 1));
    const selectionKeys = [...jointKeys, "j", "l", "0"];
    const armDriveKeys = ["[", "]"];
    const currentMotor = (): ArmMotor =>
      `${armSelection.current.side}_${armJoints[armSelection.current.joint]}`;

    const sendArm = () => {
      const dir = pressed.has("]") === pressed.has("[") ? 0 : pressed.has("]") ? 1 : -1;
      command({ type: "arm-drive", motor: currentMotor(), direction: dir });
    };

    const keydown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (event.target instanceof HTMLElement &&
          event.target.matches("input, textarea, select, [contenteditable]"))
      ) {
        return;
      }
      if (!selectionKeys.includes(key) && !armDriveKeys.includes(key)) return;
      event.preventDefault();
      if (pressed.has(key) || (event.repeat && selectionKeys.includes(key))) return;
      if (key === "0") {
        pressed.clear();
        command({ type: "arm-center" });
      } else if (selectionKeys.includes(key)) {
        const { side, joint } = armSelection.current;
        const jointIndex = jointKeys.indexOf(key);
        armSelection.current = {
          side: key === "j" ? "left" : key === "l" ? "right" : side,
          joint: jointIndex >= 0 ? jointIndex : joint,
        };
        setSelectedArm(armSelection.current);
        sendArm();
      } else {
        pressed.add(key);
        sendArm();
      }
    };

    const keyup = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (!pressed.delete(key)) return;
      sendArm();
    };

    const stop = () => {
      pressed.clear();
      sendArm();
    };

    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
      window.removeEventListener("blur", stop);
      stop();
    };
  }, [canControlArms, command]);

  const handleUploadPolicy = async (file: File) => {
    setPolicyError("");
    try {
      const record = await parseLocalOnnxUpload(file, robotModel);
      const nextList = [record, ...localPolicies.filter((p) => p.id !== record.id)];
      setLocalPolicies(nextList);
      applyPolicySelection(record.id, nextList);
    } catch (err) {
      setPolicyError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteSelectedPolicy = async () => {
    if (selectedPolicyId === BUILTIN_POLICY_ID || selectedPolicyId === LOCAL_PD_ID) return;
    await deleteLocalPolicy(selectedPolicyId);
    const nextList = localPolicies.filter((p) => p.id !== selectedPolicyId);
    setLocalPolicies(nextList);
    applyPolicySelection(scene?.g1 ? BUILTIN_POLICY_ID : LOCAL_PD_ID, nextList);
  };

  const handleSelectStoredAsset = (assetId: string) => {
    setSelectedAssetId(assetId);
    if (!assetId) {
      load(null, robotModel, null);
      return;
    }
    if (assetId === BUILTIN_ROBOT.id) {
      load(null, robotModel, {
        name: `内置 · ${BUILTIN_ROBOT.name}`,
        payload: {
          entry: BUILTIN_ROBOT.entry,
          files: [{ path: BUILTIN_ROBOT.entry, data: new TextEncoder().encode(BUILTIN_ROBOT.xml) }],
        },
      });
      return;
    }
    if (assetId === BUILTIN_SCENE.id) {
      load(null, robotModel, {
        name: `内置 · ${BUILTIN_SCENE.name}`,
        payload: {
          entry: BUILTIN_SCENE.entry,
          files: [{ path: BUILTIN_SCENE.entry, data: new TextEncoder().encode(BUILTIN_SCENE.xml) }],
        },
      });
      return;
    }
    const found = storedAssets.find((a) => a.id === assetId);
    if (!found) return;
    load(null, robotModel, {
      name: `资产库 · ${found.name}`,
      payload: { entry: found.entry, files: found.files },
    });
  };

  const modelPolicies = localPolicies.filter((p) => p.robotModel === robotModel);

  return (
    <div className="wasm-sim">
      {onBack && (
        <div className="wasm-sim-topbar">
          <div className="wasm-sim-title">
            <h2>
              {robotLabel} <span>纯本地 WASM 沙盒</span>
            </h2>
          </div>
          <button type="button" className="btn" onClick={onBack}>
            ← 返回
          </button>
        </div>
      )}

      <div className="wasm-sim-workspace">
        <aside className="wasm-sim-panel wasm-sim-left" aria-label="仿真控制台">
          <div className="wasm-sim-panel-title">
            <h3>控制台</h3>
            <span className="wasm-sim-state" data-running={Boolean(status?.running)}>
              <i />
              {stateLabel}
            </span>
          </div>

          {/* Card 1: Playback & Harness */}
          <div className="wasm-sim-card">
            <div className="wasm-sim-card-head">
              <span className="wasm-sim-card-title">运行控制</span>
              <span className="wasm-sim-meta-val" data-tone={status?.harness ? "warn" : "ok"}>
                {status ? (status.harness ? "保护绳：挂起" : "保护绳：已放开") : "—"}
              </span>
            </div>
            <div className="wasm-sim-controls">
              <button
                type="button"
                className={`wasm-sim-btn full ${status?.harness ? "primary" : "warn-soft"}`}
                disabled={!canControl || !scene?.supportsHarness}
                onClick={() => {
                  command({ type: "toggle-harness" });
                  if (status?.harness) viewport.current?.focus({ preventScroll: true });
                }}
              >
                {status?.harness ? "放开保护绳 · 开始行走" : "挂上保护绳"}
              </button>
              <button
                type="button"
                className="wasm-sim-btn"
                disabled={!canControl}
                onClick={() => {
                  shouldRun.current = !shouldRun.current;
                  command({ type: "run", running: shouldRun.current && !document.hidden });
                }}
              >
                {status?.running ? "⏸ 暂停" : "▶ 继续"}
              </button>
              <button
                type="button"
                className="wasm-sim-btn"
                disabled={!canControl}
                onClick={() => command({ type: "reset" })}
              >
                ↺ 复位
              </button>
            </div>
          </div>

          {/* Card 2: Model & Local ONNX Policy */}
          <div className="wasm-sim-card">
            <div className="wasm-sim-card-head">
              <span className="wasm-sim-card-title">机型与 WBC 策略</span>
              <Link className="wasm-sim-card-link" href="/m/guide?tab=local-policy">
                契约 / .pt 导出 ↗
              </Link>
            </div>

            <div className="wasm-sim-field">
              <label htmlFor="robot-model">机器人模型</label>
              <select
                id="robot-model"
                value={robotModel}
                disabled={loading}
                onChange={(event) => {
                  setSelectedAssetId("");
                  command({ type: "reset" });
                  load(null, event.target.value as RobotModel, null);
                }}
              >
                <option value="g1-full">G1 · 43 轴</option>
                <option value="g1-body">G1 · 29 轴</option>
                <option value="go2">Go2 · 12 轴四足</option>
                <option value="h1">H1 · 19 轴人形</option>
              </select>
            </div>

            <div className="wasm-sim-field">
              <label htmlFor="local-wbc-policy">本地策略 (ONNX Runtime Web)</label>
              <select
                id="local-wbc-policy"
                value={selectedPolicyId}
                disabled={loading || !canControl}
                onChange={(event) => applyPolicySelection(event.target.value, localPolicies)}
              >
                {scene?.g1 && (
                  <option value={BUILTIN_POLICY_ID}>内置 G1 速度策略</option>
                )}
                <option value={LOCAL_PD_ID}>纯本地 PD 站立</option>
                {modelPolicies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({(p.sizeBytes / 1024 / 1024).toFixed(1)} MB)
                  </option>
                ))}
              </select>
            </div>

            <div className="wasm-sim-inline-actions">
              <input
                ref={policyFileInput}
                type="file"
                accept=".onnx,.zip,.tar.gz,.tgz"
                hidden
                onChange={(event) => {
                  const f = event.target.files?.[0];
                  if (f) void handleUploadPolicy(f);
                  event.target.value = "";
                }}
              />
              <button
                type="button"
                className="wasm-sim-btn compact"
                disabled={loading || !canControl}
                onClick={() => policyFileInput.current?.click()}
                title="上传 .onnx 或包含 policy.onnx + deploy.yaml 的 .zip / .tar.gz（≤50MB）"
              >
                + 导入策略
              </button>
              {selectedPolicyId !== BUILTIN_POLICY_ID && selectedPolicyId !== LOCAL_PD_ID && (
                <button
                  type="button"
                  className="wasm-sim-btn compact danger"
                  style={{ flex: "0 0 auto" }}
                  onClick={() => void handleDeleteSelectedPolicy()}
                >
                  删除
                </button>
              )}
            </div>

            <div className="wasm-sim-meta-row">
              <span>策略状态</span>
              <span
                className="wasm-sim-meta-val"
                data-tone={
                  status?.policyMode === "onnx" && status.policyState === "ready"
                    ? "ok"
                    : status?.policyState === "error"
                      ? "warn"
                      : undefined
                }
                title={status?.policyName}
              >
                {status?.policyMode === "onnx"
                  ? status.policyState === "ready"
                    ? "就绪"
                    : status.policyState === "loading"
                      ? "加载中"
                      : "异常"
                  : "PD 站立"}
              </span>
            </div>

            {scene?.customRobotNotice && (
              <p className="wasm-sim-alert warn" role="alert">
                {scene.customRobotNotice}
              </p>
            )}
            {policyError && (
              <p className="wasm-sim-alert" role="alert">
                {policyError}
              </p>
            )}
          </div>

          {/* Card 3: Scene Selection */}
          <div className="wasm-sim-card">
            <div className="wasm-sim-card-head">
              <span className="wasm-sim-card-title">仿真场景</span>
              <Link className="wasm-sim-card-link" href="/m/guide?tab=local-scene">
                场景契约 ↗
              </Link>
            </div>

            <select
              id="stored-asset-select"
              aria-label="从资产库选择场景"
              value={selectedAssetId}
              disabled={loading}
              onChange={(event) => handleSelectStoredAsset(event.target.value)}
            >
              <option value="">默认场景 ({robotLabel})</option>
              <option value={BUILTIN_ROBOT.id}>[内置] {BUILTIN_ROBOT.name}</option>
              <option value={BUILTIN_SCENE.id}>[内置] {BUILTIN_SCENE.name}</option>
              {storedAssets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  [{asset.kind}] {asset.name}
                </option>
              ))}
            </select>

            <div className="wasm-sim-inline-actions">
              <input
                ref={fileInput}
                aria-label="选择场景文件"
                type="file"
                accept=".xml,.zip,.mjz,.tar.gz,.tgz"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) {
                    setSelectedAssetId("");
                    load(file, robotModel, null);
                  }
                  event.target.value = "";
                }}
              />
              <button
                type="button"
                className="wasm-sim-btn compact"
                onClick={() => fileInput.current?.click()}
                title="导入 MJCF .xml、.zip 或 .tar.gz（≤50MB；纯环境包自动挂载标准 G1）"
              >
                导入本地场景
              </button>
              <button
                type="button"
                className="wasm-sim-btn compact"
                onClick={() => {
                  setSelectedAssetId("");
                  load(null, robotModel, null);
                }}
              >
                恢复默认
              </button>
            </div>

            <div className="wasm-sim-meta-row" data-testid="scene-name">
              <span>当前场景</span>
              <span className="wasm-sim-meta-val" title={sceneName}>
                {loading ? "编译场景中…" : sceneName}
              </span>
            </div>

            {error && scene && (
              <p className="wasm-sim-alert" role="alert">
                场景加载失败：{error}
              </p>
            )}
          </div>

          {/* Card 4: Compact 2-Column Telemetry Grid */}
        </aside>

        <section className="wasm-sim-center">
          <section
            ref={viewport}
            className="wasm-sim-viewport"
            tabIndex={0}
            aria-label="三维物理仿真视图"
            onPointerDown={() => viewport.current?.focus({ preventScroll: true })}
          >
            {scene && (
              <WasmViewport
                scene={scene}
                sceneGeneration={sceneGeneration}
                robotModel={robotModel}
                frameRef={frame}
                follow={followCam}
              />
            )}
            {!scene && (
              <div className="wasm-sim-overlay" role={error ? "alert" : "status"}>
                <strong>{error ? "启动仿真失败" : `正在加载 ${robotLabel} 场景`}</strong>
                <span>{error || "正在准备 MuJoCo WASM、MJCF 和机器人网格…"}</span>
              </div>
            )}

            {canControl && (
              <section className="wasm-sim-arm-help" aria-label="输入与策略状态">
                <p className="wasm-sim-hud-vel">
                  vx {inputHud.vx.toFixed(2)} · vy {inputHud.vy.toFixed(2)} · wz{" "}
                  {inputHud.wz.toFixed(2)}
                </p>
              </section>
            )}
            <div className="wasm-sim-view-mode" role="group" aria-label="相机视角">
              <button type="button" data-active={!followCam} onClick={() => setFollowCam(false)}>
                自由
              </button>
              <button type="button" data-active={followCam} onClick={() => setFollowCam(true)}>
                跟随
              </button>
            </div>
          </section>

          <div className="wasm-sim-bottom">
          <div className="wasm-sim-card">
            <div className="wasm-sim-card-head">
              <span className="wasm-sim-card-title">实时遥测</span>
              <span className="wasm-sim-meta-val" style={{ fontSize: 10.5 }}>
                接触点 {status?.contacts ?? "—"}
              </span>
            </div>
            <dl className="wasm-sim-telemetry">
              <div className="wasm-sim-metric">
                <dt>仿真时间</dt>
                <dd data-testid="sim-time">
                  {status?.time.toFixed(1) ?? "—"} <small>s</small>
                </dd>
              </div>
              <div className="wasm-sim-metric">
                <dt>推理耗时</dt>
                <dd>
                  {status?.policyMode === "onnx" && status.policyState === "ready"
                    ? status.inferMs.toFixed(1)
                    : "—"}{" "}
                  <small>ms</small>
                </dd>
              </div>
              <div className="wasm-sim-metric">
                <dt>基座高度</dt>
                <dd data-testid="pelvis-height">
                  {scene?.supportsHarness ? (status?.pelvisHeight.toFixed(2) ?? "—") : "—"}{" "}
                  <small>m</small>
                </dd>
              </div>
              {scene?.g1 ? (
                <div className="wasm-sim-metric">
                  <dt>世界坐标 X</dt>
                  <dd data-testid="pelvis-x">
                    {status?.pelvisX.toFixed(2) ?? "—"} <small>m</small>
                  </dd>
                </div>
              ) : (
                <div className="wasm-sim-metric">
                  <dt>保护绳</dt>
                  <dd className="wasm-sim-harness-status" data-attached={status?.harness}>
                    {status ? (status.harness ? "已挂起" : "已放开") : "—"}
                  </dd>
                </div>
              )}
              {scene?.g1 && (
                <>
                  <div className="wasm-sim-metric">
                    <dt>机身朝向</dt>
                    <dd data-testid="base-heading">
                      {status?.headingDegrees.toFixed(0) ?? "—"} <small>°</small>
                    </dd>
                  </div>
                  <div className="wasm-sim-metric">
                    <dt>保护绳</dt>
                    <dd className="wasm-sim-harness-status" data-attached={status?.harness}>
                      {status ? (status.harness ? "已挂起" : "已放开") : "—"}
                    </dd>
                  </div>
                </>
              )}
            </dl>
          </div>
          </div>
        </section>

        <aside className="wasm-sim-panel wasm-sim-right" aria-label="命令与关节">
          <div className="wasm-sim-panel-title">
            <h3>命令与关节</h3>
          </div>

          <div className="wasm-sim-card">
            <div className="wasm-sim-card-head">
              <span className="wasm-sim-card-title">姿势与速度</span>
              <span className="wasm-sim-meta-val" title="生效中 vx / vy / wz">
                {applied.vx.toFixed(2)} / {applied.vy.toFixed(2)} / {applied.wz.toFixed(2)}
              </span>
            </div>
            {caps && caps.presets.length > 0 && (
              <div className="wasm-sim-cmd-row" role="group" aria-label="姿势预设">
                <span className="wasm-sim-cmd-label">姿势</span>
                <button
                  type="button"
                  className="wasm-sim-chip"
                  data-active={heightPick === null}
                  onClick={() => {
                    setHeightPick(null);
                    command({ type: "height-cmd", height: null });
                  }}
                >
                  自动
                </button>
                {caps.presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="wasm-sim-chip"
                    data-active={heightPick === p.id}
                    title={`height command ${p.height.toFixed(2)} m`}
                    onClick={() => {
                      setHeightPick(p.id);
                      command({ type: "height-cmd", height: p.height });
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            )}
            {caps && (
              <div className="wasm-sim-manual" role="group" aria-label="速度设定">
                <span className="wasm-sim-cmd-label">速度</span>
                {(["vx", "vy", "wz"] as const).map((k) => {
                  const r = caps.velRanges[k === "wz" ? "yaw" : k === "vx" ? "x" : "y"];
                  return (
                    <label key={k} className="wasm-sim-num" title={`声明范围 ${r[0]} ~ ${r[1]}`}>
                      <span>{k}</span>
                      <input
                        type="number"
                        step={0.05}
                        min={0}
                        max={r[1]}
                        value={speedSet[k]}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setSpeedSet((m) => ({ ...m, [k]: Number.isFinite(v) ? v : 0 }));
                        }}
                      />
                    </label>
                  );
                })}
                <button
                  type="button"
                  className="wasm-sim-btn primary"
                  title={`生效中 vx ${applied.vx.toFixed(2)} · vy ${applied.vy.toFixed(2)} · wz ${applied.wz.toFixed(2)}`}
                  onClick={applySpeed}
                >
                  {flash ? "已应用 ✓" : "应用速度"}
                </button>
              </div>
            )}
          </div>

          {canControlArms && (
            <div className="wasm-sim-card">
              <div className="wasm-sim-card-head">
                <span className="wasm-sim-card-title">手臂微调</span>
                <span className="wasm-sim-meta-val">
                  {armState ? `${armState.angle.toFixed(2)} rad` : "—"}
                </span>
              </div>
              <div className="wasm-sim-cmd-row" role="group" aria-label="手臂选择">
                <button
                  type="button"
                  className="wasm-sim-chip"
                  data-active={selectedArm.side === "left"}
                  onClick={() => setSelectedArm({ side: "left", joint: selectedArm.joint })}
                >
                  左臂
                </button>
                <button
                  type="button"
                  className="wasm-sim-chip"
                  data-active={selectedArm.side === "right"}
                  onClick={() => setSelectedArm({ side: "right", joint: selectedArm.joint })}
                >
                  右臂
                </button>
              </div>
              <div className="wasm-sim-field">
                <label htmlFor="arm-joint">关节</label>
                <select
                  id="arm-joint"
                  value={selectedArm.joint}
                  onChange={(e) =>
                    setSelectedArm({ side: selectedArm.side, joint: Number(e.target.value) })
                  }
                >
                  {armJointLabels.map((label, i) => (
                    <option key={label} value={i}>
                      {i + 1} · {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="wasm-sim-arm-actions">
                <button
                  type="button"
                  className="wasm-sim-btn"
                  onPointerDown={() =>
                    command({ type: "arm-drive", motor: activeMotor, direction: -1 })
                  }
                  onPointerUp={() =>
                    command({ type: "arm-drive", motor: activeMotor, direction: 0 })
                  }
                  onPointerLeave={() =>
                    command({ type: "arm-drive", motor: activeMotor, direction: 0 })
                  }
                >
                  −
                </button>
                <button
                  type="button"
                  className="wasm-sim-btn"
                  onPointerDown={() =>
                    command({ type: "arm-drive", motor: activeMotor, direction: 1 })
                  }
                  onPointerUp={() =>
                    command({ type: "arm-drive", motor: activeMotor, direction: 0 })
                  }
                  onPointerLeave={() =>
                    command({ type: "arm-drive", motor: activeMotor, direction: 0 })
                  }
                >
                  +
                </button>
                <button
                  type="button"
                  className="wasm-sim-btn"
                  onClick={() => command({ type: "arm-center" })}
                >
                  归零
                </button>
              </div>
            </div>
          )}

          <div className="wasm-sim-card">
            <div className="wasm-sim-card-head">
              <span className="wasm-sim-card-title">输入</span>
              <span className="wasm-sim-meta-val">
                {inputHud.padConnected ? "手柄已连接" : "手柄未检测到"}
              </span>
            </div>
            <label className="wasm-sim-checkbox">
              <input
                type="checkbox"
                checked={directKeyboard}
                onChange={(e) => setDirectKeyboard(e.target.checked)}
              />
              <span>免按 Shift 直接 WASD 控制</span>
            </label>
          </div>
        </aside>
      </div>
    </div>
  );
}
