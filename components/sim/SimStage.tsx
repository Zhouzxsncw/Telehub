"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import * as THREE from "three";
import { ExpandIcon } from "@/components/shell/icons";
import { publishSimSnapshot, resetSimSnapshot } from "@/lib/sim/bus";
import { SimEngine, type SimAssetFiles, type SimStats } from "@/lib/sim/engine";
import { inputSampler } from "@/lib/input/sampler";

type Status = "loading" | "ready" | "error";

export default function SimStage({
  asset,
  name,
  single = false,
  staticPreview = false,
  onStats,
}: {
  asset: SimAssetFiles;
  name: string;
  single?: boolean;
  staticPreview?: boolean;
  onStats?: (stats: SimStats) => void;
}) {
  const canvasA = useRef<HTMLCanvasElement>(null);
  const canvasB = useRef<HTMLCanvasElement>(null);
  const wrapA = useRef<HTMLDivElement>(null);
  const wrapB = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState("");
  const [stats, setStats] = useState<SimStats | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    inputSampler.start();
    let cancelled = false;
    let raf = 0;
    let engine: SimEngine | null = null;
    let observer: ResizeObserver | null = null;
    let viewScene: THREE.Scene | null = null;
    let rendererA: THREE.WebGLRenderer | null = null;
    let rendererB: THREE.WebGLRenderer | null = null;
    let observerSnapshotKeys: { onKeyDown: (e: KeyboardEvent) => void; onKeyUp: (e: KeyboardEvent) => void } | null = null;

    const boot = async () => {
      try {
        setStatus("loading");
        const e = await SimEngine.create(asset);
        if (cancelled) {
          e.dispose();
          return;
        }
        engine = e;
        setStats(e.stats);
        onStats?.(e.stats);

        const actNames: string[] = [];
        for (let i = 0; i < e.stats.nu; i++) {
          try {
            actNames.push(String(e.model.actuator(i).name ?? ""));
          } catch {
            actNames.push("");
          }
        }
        const fingerIdx: number[] = [];
        const armIdx: number[] = [];
        actNames.forEach((act, i) => {
          if (/(finger|hand|gripper)/i.test(act)) fingerIdx.push(i);
          else if (/(shoulder|elbow|wrist)/i.test(act)) armIdx.push(i);
        });
        const restIdx = actNames.map((_, i) => i).filter((i) => !fingerIdx.includes(i));
        const mainIdx = (armIdx.length >= 4 ? armIdx : restIdx).slice(0, 4);

        const mj = e.mj;
        const geomObjType = mj.mjtObj.mjOBJ_GEOM.value;

        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0xdfeae3);
        scene.fog = new THREE.Fog(0xdfeae3, 3.2, 9.5);
        viewScene = scene;
        scene.add(new THREE.AmbientLight(0xffffff, 0.35));
        scene.add(new THREE.HemisphereLight(0xffffff, 0xd2e0d7, 0.75));
        const key = new THREE.DirectionalLight(0xffffff, 1.35);
        key.position.set(2.2, -1.8, 3.4);
        key.castShadow = true;
        key.shadow.mapSize.set(1024, 1024);
        key.shadow.camera.left = -1.6;
        key.shadow.camera.right = 1.6;
        key.shadow.camera.top = 1.6;
        key.shadow.camera.bottom = -1.6;
        key.shadow.camera.near = 0.2;
        key.shadow.camera.far = 8;
        key.shadow.bias = -0.0012;
        scene.add(key);
        const fill = new THREE.DirectionalLight(0xdcefe6, 0.45);
        fill.position.set(-3, 2.4, 2.2);
        scene.add(fill);

        const grid = new THREE.GridHelper(9, 45, 0x93b6a7, 0xc9dad1);
        grid.rotation.x = Math.PI / 2;
        grid.position.z = 0.002;
        const gridMat = grid.material as THREE.LineBasicMaterial;
        gridMat.transparent = true;
        gridMat.opacity = 0.32;
        scene.add(grid);

        const objectByGeom = new Map<number, THREE.Object3D>();
        const unitSphere = new THREE.SphereGeometry(1, 28, 18);

        for (let gid = 0; gid < e.model.ngeom; gid++) {
          const g = e.model.geom(gid);
          const type = Number(g.type);
          if (!Number.isFinite(type)) continue;
          if (Number(g.group) === 3) continue;
          const size = Array.from(g.size as ArrayLike<number>);
          const rgba = Array.from(g.rgba as ArrayLike<number>);
          const color = new THREE.Color(rgba[0], rgba[1], rgba[2]);
          const material = new THREE.MeshStandardMaterial({
            color,
            roughness: 0.85,
            metalness: 0.02,
            side: THREE.DoubleSide,
            transparent: rgba[3] < 1,
            opacity: rgba[3],
          });

          let geometry: THREE.BufferGeometry | null = null;
          let scale: [number, number, number] | null = null;

          if (type === 0) {
            geometry = new THREE.PlaneGeometry(18, 18);
          } else if (type === 2) {
            geometry = new THREE.SphereGeometry(size[0], 28, 18);
          } else if (type === 3) {
            geometry = new THREE.CapsuleGeometry(
              size[0],
              Math.max(size[1] * 2, 0.001),
              8,
              18,
            );
            geometry.rotateX(Math.PI / 2);
          } else if (type === 4) {
            geometry = unitSphere.clone();
            scale = [size[0], size[1], size[2]];
          } else if (type === 5) {
            geometry = new THREE.CylinderGeometry(
              size[0],
              size[0],
              Math.max(size[1] * 2, 0.001),
              28,
            );
            geometry.rotateX(Math.PI / 2);
          } else if (type === 6) {
            geometry = new THREE.BoxGeometry(size[0] * 2, size[1] * 2, size[2] * 2);
          } else if (type === 7) {
            geometry = buildMeshGeometry(e.model, Number(g.dataid));
          }

          if (!geometry) continue;
          const mesh = new THREE.Mesh(geometry, material);
          if (scale) mesh.scale.set(scale[0], scale[1], scale[2]);
          mesh.castShadow = type !== 0;
          mesh.receiveShadow = true;
          scene.add(mesh);
          objectByGeom.set(gid, mesh);
        }

        // Frame any uploaded model: derive a centre and radius from body poses.
        const bodyNames: string[] = [];
        const points: THREE.Vector3[] = [];
        for (let i = 1; i < e.stats.nbody; i++) {
          try {
            const b = e.data.body(i);
            if (b?.name) bodyNames.push(b.name);
            const p = b.xpos as ArrayLike<number>;
            points.push(new THREE.Vector3(p[0], p[1], p[2]));
          } catch {
            /* skip */
          }
        }
        const center = new THREE.Vector3();
        points.forEach((p) => center.add(p));
        if (points.length) center.divideScalar(points.length);
        else center.set(0, 0, 0.5);
        let radius = 0.6;
        points.forEach((p) => {
          radius = Math.max(radius, p.distanceTo(center));
        });
        radius = Math.min(Math.max(radius, 0.6), 2.5);

        const pickBody = (candidates: string[], contains = false) => {
          for (const c of candidates) {
            const exact = bodyNames.find((n) => n.toLowerCase() === c);
            if (exact) return exact;
          }
          if (contains) {
            for (const c of candidates) {
              const hit = bodyNames.find((n) => n.toLowerCase().includes(c));
              if (hit) return hit;
            }
          }
          return null;
        };
        const rootName =
          pickBody(["base", "pelvis", "torso", "trunk", "chassis", "body"], true) ??
          bodyNames[0] ??
          null;
        const headName = pickBody(["head"], true);
        const sceneCam = new THREE.PerspectiveCamera(50, 16 / 9, 0.02, radius * 20);
        sceneCam.up.set(0, 0, 1);
        sceneCam.position.set(
          center.x + radius * 1.5,
          center.y - radius * 1.5,
          center.z + radius * 0.5,
        );
        sceneCam.lookAt(center);

        const headCam = new THREE.PerspectiveCamera(60, 16 / 9, 0.01, radius * 12);
        headCam.up.set(0, 0, 1);

        rendererA = new THREE.WebGLRenderer({
          canvas: canvasA.current as HTMLCanvasElement,
          antialias: true,
        });
        rendererA.setClearColor(0xdfeae3, 1);
        rendererA.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        rendererA.toneMapping = THREE.ACESFilmicToneMapping;
        rendererA.toneMappingExposure = 0.95;
        rendererA.shadowMap.enabled = true;
        rendererA.shadowMap.type = THREE.PCFShadowMap;

        if (!single) {
          rendererB = new THREE.WebGLRenderer({
            canvas: canvasB.current as HTMLCanvasElement,
            antialias: true,
          });
          rendererB.setClearColor(0xdfeae3, 1);
          rendererB.setPixelRatio(Math.min(window.devicePixelRatio, 2));
          rendererB.toneMapping = THREE.ACESFilmicToneMapping;
          rendererB.toneMappingExposure = 0.95;
          rendererB.shadowMap.enabled = true;
          rendererB.shadowMap.type = THREE.PCFShadowMap;
        }

        const resize = () => {
          const a = wrapA.current;
          if (a && rendererA) {
            const w = a.clientWidth;
            const h = a.clientHeight;
            if (w && h) {
              rendererA.setSize(w, h, false);
              sceneCam.aspect = w / h;
              sceneCam.updateProjectionMatrix();
            }
          }
          const b = wrapB.current;
          if (b && rendererB) {
            const w = b.clientWidth;
            const h = b.clientHeight;
            if (w && h) {
              rendererB.setSize(w, h, false);
              headCam.aspect = w / h;
              headCam.updateProjectionMatrix();
            }
          }
        };
        resize();
        observer = new ResizeObserver(resize);
        if (wrapA.current) observer.observe(wrapA.current);
        if (wrapB.current) observer.observe(wrapB.current);

        const targets = new Array(e.stats.nu).fill(0);
        const keys = new Set<string>();
        const onKeyDown = (ev: KeyboardEvent) => {
          const tag = (ev.target as HTMLElement | null)?.tagName;
          if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
          const k = ev.key.toLowerCase();
          if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", "q", "e"].includes(k)) {
            ev.preventDefault();
            keys.add(k);
          }
        };
        const onKeyUp = (ev: KeyboardEvent) => keys.delete(ev.key.toLowerCase());
        window.addEventListener("keydown", onKeyDown);
        window.addEventListener("keyup", onKeyUp);
        observerSnapshotKeys = { onKeyDown, onKeyUp };
        const matrix = new THREE.Matrix4();
        const ax = new THREE.Vector3();
        const ay = new THREE.Vector3();
        const az = new THREE.Vector3();
        const eye = new THREE.Vector3();
        const lookAt = new THREE.Vector3();
        let lastTime = performance.now();
        let frames = 0;
        let fpsTime = lastTime;
        let fps = 0;
        let lastPublish = 0;

        const clamp = (v: number, lo: number, hi: number) =>
          Math.min(hi, Math.max(lo, v));

        const move = (slot: number, delta: number) => {
          const idx = mainIdx[slot];
          if (idx === undefined) return;
          targets[idx] = clamp(targets[idx] + delta, e.ctrlMin[idx], e.ctrlMax[idx]);
        };

        const frame = (now: number) => {
          if (cancelled) return;
          const dt = Math.min((now - lastTime) / 1000, 0.05);
          lastTime = now;

          let armed = false;
          const pad = inputSampler.getSnapshot().pad;
          if (!pad && e.stats.nu > 0) {
            const rate = 1.2;
            const kx = (keys.has("d") ? 1 : 0) - (keys.has("a") ? 1 : 0);
            const ky = (keys.has("w") ? 1 : 0) - (keys.has("s") ? 1 : 0);
            const kz = (keys.has("arrowup") ? 1 : 0) - (keys.has("arrowdown") ? 1 : 0);
            const kr = (keys.has("arrowright") ? 1 : 0) - (keys.has("arrowleft") ? 1 : 0);
            const grip = ((keys.has("e") ? 1 : 0) - (keys.has("q") ? 1 : 0)) * 0.16 * dt;
            move(0, kx * rate * dt);
            move(1, ky * rate * dt);
            move(2, kz * rate * dt);
            move(3, kr * rate * 0.6 * dt);
            for (const idx of fingerIdx) {
              targets[idx] = clamp(targets[idx] + grip, e.ctrlMin[idx], e.ctrlMax[idx]);
            }
            armed = keys.size > 0;
          }
          if (pad && e.stats.nu > 0) {
            armed = !!pad.buttons[4]?.pressed;
            if (armed) {
              const a = pad.axes;
              const rate = 1.5;
              move(0, (a[0] ?? 0) * rate * dt);
              move(1, -(a[1] ?? 0) * rate * dt);
              move(2, -(a[3] ?? 0) * rate * dt);
              move(3, -(a[2] ?? 0) * rate * 0.6 * dt);
              const grip = ((pad.buttons[7]?.value ?? 0) - (pad.buttons[6]?.value ?? 0)) * 0.16 * dt;
              for (const idx of fingerIdx) {
                targets[idx] = clamp(targets[idx] + grip, e.ctrlMin[idx], e.ctrlMax[idx]);
              }
            }
          }

          if (!staticPreview) e.step(dt, targets);
          e.updateScene();

          for (let i = 0; i < e.geomCount; i++) {
            const sg = e.geomAt(i);
            if (!sg || sg.objtype !== geomObjType) continue;
            const obj = objectByGeom.get(sg.objid);
            if (!obj) continue;
            const p = sg.pos;
            const m = sg.mat;
            matrix.set(
              m[0], m[1], m[2], p[0],
              m[3], m[4], m[5], p[1],
              m[6], m[7], m[8], p[2],
              0, 0, 0, 1,
            );
            obj.position.setFromMatrixPosition(matrix);
            obj.quaternion.setFromRotationMatrix(matrix);
          }

          const head = headName ? e.bodyPose(headName) : null;
          if (head) {
            const [hx, hy, hz] = head.pos;
            const hm = head.mat;
            ax.set(hm[0], hm[3], hm[6]);
            az.set(hm[2], hm[5], hm[8]);
            eye.set(hx + ax.x * 0.12 + az.x * 0.02, hy + ax.y * 0.12 + az.y * 0.02, hz + ax.z * 0.12 + az.z * 0.02);
            headCam.position.copy(eye);
            lookAt.set(hx + ax.x * 1.0 - az.x * 0.06, hy + ax.y * 1.0 - az.y * 0.06, hz + ax.z * 1.0 - az.z * 0.06);
            headCam.lookAt(lookAt);
          } else {
          const base = rootName ? e.bodyPose(rootName) : null;
          if (base) {
            const [x, y, z] = base.pos;
            const m = base.mat;
            ax.set(m[0], m[3], m[6]);
            ay.set(m[1], m[4], m[7]);
            az.set(m[2], m[5], m[8]);
            eye.set(
              x - ax.x * radius * 0.5 + ay.x * radius * 0.37 + az.x * radius * 0.85,
              y - ax.y * radius * 0.5 + ay.y * radius * 0.37 + az.y * radius * 0.85,
              z - ax.z * radius * 0.5 + ay.z * radius * 0.37 + az.z * radius * 0.85,
            );
            headCam.position.copy(eye);
            lookAt.set(
              x + ax.x * radius * 1.2 + ay.x * radius * 0.05 - az.x * radius * 0.35,
              y + ax.y * radius * 1.2 + ay.y * radius * 0.05 - az.y * radius * 0.35,
              z + ax.z * radius * 1.2 + ay.z * radius * 0.05 - az.z * radius * 0.35,
            );
            headCam.lookAt(lookAt);
          }
          }

          if (rendererA) rendererA.render(scene, sceneCam);
          if (rendererB) rendererB.render(scene, headCam);

          frames++;
          if (now - fpsTime > 500) {
            fps = Math.round((frames * 1000) / (now - fpsTime));
            frames = 0;
            fpsTime = now;
          }

          if (now - lastPublish > 200) {
            lastPublish = now;
            publishSimSnapshot({
              ready: true,
              armed,
              assetName: name,
              fps,
              simTime: e.time,
              stats: e.stats,
              targets: [...targets],
              mainTargets: mainIdx.map((i) => targets[i] ?? 0),
              q: e.jointPositions().slice(0, 8),
            });
          }

          raf = requestAnimationFrame(frame);
        };

        setStatus("ready");
        raf = requestAnimationFrame(frame);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setStatus("error");
        resetSimSnapshot();
      }
    };

    boot();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      observer?.disconnect();
      inputSampler.stop();
      if (observerSnapshotKeys) {
        window.removeEventListener("keydown", observerSnapshotKeys.onKeyDown);
        window.removeEventListener("keyup", observerSnapshotKeys.onKeyUp);
      }
      if (viewScene) {
        viewScene.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.geometry) mesh.geometry.dispose();
          const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat?.dispose();
        });
      }
      rendererA?.dispose();
      rendererB?.dispose();
      engine?.dispose();
      resetSimSnapshot();
    };
  }, [asset, name, single, staticPreview, reloadKey]);

  const toggleFullscreen = (ref: RefObject<HTMLDivElement | null>) => {
    if (!document.fullscreenElement) ref.current?.requestFullscreen?.();
    else document.exitFullscreen?.();
  };

  const badge = stats ? `${stats.nq} qpos` : "—";

  return (
    <>
      {!single && (
        <section className="panel">
          <div className="panel-head">
            <span className="grip">
              <i />
              <i />
              <i />
              <i />
            </span>
            <span>第一视角 · head_cam</span>
            <span className="sp">
              <span style={{ fontSize: 9.5, color: "#a9b4ad" }}>mujoco_wasm</span>
              <button className="icon-btn" title="全屏" onClick={() => toggleFullscreen(wrapB)}>
                <ExpandIcon />
              </button>
            </span>
          </div>
          <div className="viewport" ref={wrapB}>
            <canvas ref={canvasB} className="sim-canvas" />
            <div className="cam-label">
              <span className="dot" />
              head_cam
            </div>
            <div className="cam-badges">
              <span>WASM</span>
              <span>{badge}</span>
            </div>
            <div className="cam-hint">头部相机 · 随底盘朝向</div>
            <div className="cam-status">
              {status === "ready" ? `MuJoCo · ${stats?.nu ?? 0} ctrl` : "初始化"}
            </div>
            {status !== "ready" && (
              <div className="sim-cover">
                <span>{status === "loading" ? "加载 MuJoCo WASM…" : error}</span>
                {status === "error" && (
                  <button className="btn" onClick={() => setReloadKey((k) => k + 1)}>
                    重新加载
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <span className="grip">
            <i />
            <i />
            <i />
            <i />
          </span>
          <span>{single ? "资产预览 · scene_cam" : "第三视角 · scene_cam"}</span>
          <span className="sp">
            <span style={{ fontSize: 9.5, color: "#a9b4ad" }}>mujoco_wasm</span>
            <button className="icon-btn" title="全屏" onClick={() => toggleFullscreen(wrapA)}>
              <ExpandIcon />
            </button>
          </span>
        </div>
        <div className="viewport" ref={wrapA}>
          <canvas ref={canvasA} className="sim-canvas" />
          <div className="cam-label">
            <span className="dot" />
            scene_cam
          </div>
          <div className="cam-badges">
            <span>WASM</span>
            <span>{badge}</span>
          </div>
          <div className="cam-hint">LB 使能 · 摇杆控制 · 无手柄用 WASD/方向键</div>
          <div className="cam-status">
            {status === "ready" ? `MuJoCo · ${stats?.nu ?? 0} ctrl` : "初始化"}
          </div>
          {status !== "ready" && (
            <div className="sim-cover">
              <span>{status === "loading" ? "加载 MuJoCo WASM…" : error}</span>
              {status === "error" && (
                <button className="btn" onClick={() => setReloadKey((k) => k + 1)}>
                  重新加载
                </button>
              )}
            </div>
          )}
        </div>
      </section>
    </>
  );
}

function buildMeshGeometry(model: any, meshId: number): THREE.BufferGeometry | null {
  if (meshId < 0 || meshId >= model.nmesh) return null;
  const vertNum = Number(model.mesh_vertnum[meshId]);
  const vertAdr = Number(model.mesh_vertadr[meshId]) * 3;
  const faceNum = Number(model.mesh_facenum[meshId]);
  const faceAdr = Number(model.mesh_faceadr[meshId]) * 3;
  if (!vertNum || !faceNum) return null;

  // Copy straight out of the wasm heap views; Array.from() copies here are
  // large enough to stall or OOM low-memory browsers on the G1 model.
  const rawVerts = model.mesh_vert as Float32Array | Float64Array | number[];
  const rawFaces = model.mesh_face as Int32Array | Uint32Array | number[];
  const vSlice = rawVerts.slice(vertAdr, vertAdr + vertNum * 3);
  const fSlice = rawFaces.slice(faceAdr, faceAdr + faceNum * 3);
  const verts = vSlice instanceof Float32Array ? vSlice : new Float32Array(vSlice as ArrayLike<number>);
  const indices = fSlice instanceof Uint32Array ? fSlice : new Uint32Array(fSlice as ArrayLike<number>);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(verts, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  return geometry;
}
