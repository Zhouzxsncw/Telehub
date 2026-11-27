import * as THREE from "three";
import type { SimEngine } from "@/lib/sim/engine";

export type RenderView = "scene" | "ego";

function buildMeshGeometry(model: any, meshId: number): THREE.BufferGeometry | null {
  if (meshId < 0 || meshId >= model.nmesh) return null;
  const vertNum = Number(model.mesh_vertnum[meshId]);
  const vertAdr = Number(model.mesh_vertadr[meshId]) * 3;
  const faceNum = Number(model.mesh_facenum[meshId]);
  const faceAdr = Number(model.mesh_faceadr[meshId]) * 3;
  if (!vertNum || !faceNum) return null;

  const rawVerts = model.mesh_vert as Float32Array | Float64Array | number[];
  const rawFaces = model.mesh_face as Int32Array | Uint32Array | number[];
  const vSlice = rawVerts.slice(vertAdr, vertAdr + vertNum * 3);
  const fSlice = rawFaces.slice(faceAdr, faceAdr + faceNum * 3);
  const verts =
    vSlice instanceof Float32Array ? vSlice : new Float32Array(vSlice as ArrayLike<number>);
  const indices =
    fSlice instanceof Uint32Array ? fSlice : new Uint32Array(fSlice as ArrayLike<number>);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(verts, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  return geometry;
}

export class MjcfRenderer {
  private readonly engine: SimEngine;
  private readonly scene: THREE.Scene;
  private readonly objectByGeom = new Map<number, THREE.Object3D>();
  private readonly geomObjType: number;
  private readonly sceneCam: THREE.PerspectiveCamera;
  private readonly egoCam: THREE.PerspectiveCamera;
  private readonly rootName: string | null;
  private readonly headName: string | null;
  private readonly radius: number;
  private readonly bg: number;

  private renderers = new Map<RenderView, { renderer: THREE.WebGLRenderer; canvas: HTMLCanvasElement }>();
  private readonly matrix = new THREE.Matrix4();
  private readonly ax = new THREE.Vector3();
  private readonly ay = new THREE.Vector3();
  private readonly az = new THREE.Vector3();
  private readonly eye = new THREE.Vector3();
  private readonly lookAt = new THREE.Vector3();
  private readonly camTarget = new THREE.Vector3();

  constructor(engine: SimEngine, opts?: { background?: number }) {
    this.engine = engine;
    this.bg = opts?.background ?? 0xdfeae3;
    this.geomObjType = engine.mj.mjtObj.mjOBJ_GEOM.value;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(this.bg);
    scene.fog = new THREE.Fog(this.bg, 4.5, 16);
    this.scene = scene;

    scene.add(new THREE.AmbientLight(0xffffff, 0.38));
    scene.add(new THREE.HemisphereLight(0xffffff, 0xd2e0d7, 0.75));

    const key = new THREE.DirectionalLight(0xffffff, 1.35);
    key.position.set(2.2, -1.8, 3.4);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -2.5;
    key.shadow.camera.right = 2.5;
    key.shadow.camera.top = 2.5;
    key.shadow.camera.bottom = -2.5;
    key.shadow.camera.near = 0.2;
    key.shadow.camera.far = 10;
    key.shadow.bias = -0.0012;
    scene.add(key);

    const fill = new THREE.DirectionalLight(0xdcefe6, 0.45);
    fill.position.set(-3, 2.4, 2.2);
    scene.add(fill);

    const grid = new THREE.GridHelper(16, 64, 0x93b6a7, 0xc9dad1);
    grid.rotation.x = Math.PI / 2;
    grid.position.z = 0.002;
    const gridMat = grid.material as THREE.LineBasicMaterial;
    gridMat.transparent = true;
    gridMat.opacity = 0.34;
    scene.add(grid);

    const unitSphere = new THREE.SphereGeometry(1, 28, 18);

    for (let gid = 0; gid < engine.model.ngeom; gid++) {
      const g = engine.model.geom(gid);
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
        geometry = new THREE.PlaneGeometry(24, 24);
      } else if (type === 2) {
        geometry = new THREE.SphereGeometry(size[0], 28, 18);
      } else if (type === 3) {
        geometry = new THREE.CapsuleGeometry(size[0], Math.max(size[1] * 2, 0.001), 8, 18);
        geometry.rotateX(Math.PI / 2);
      } else if (type === 4) {
        geometry = unitSphere.clone();
        scale = [size[0], size[1], size[2]];
      } else if (type === 5) {
        geometry = new THREE.CylinderGeometry(size[0], size[0], Math.max(size[1] * 2, 0.001), 28);
        geometry.rotateX(Math.PI / 2);
      } else if (type === 6) {
        geometry = new THREE.BoxGeometry(size[0] * 2, size[1] * 2, size[2] * 2);
      } else if (type === 7) {
        geometry = buildMeshGeometry(engine.model, Number(g.dataid));
      }

      if (!geometry) continue;
      const mesh = new THREE.Mesh(geometry, material);
      if (scale) mesh.scale.set(scale[0], scale[1], scale[2]);
      mesh.castShadow = type !== 0;
      mesh.receiveShadow = true;
      scene.add(mesh);
      this.objectByGeom.set(gid, mesh);
    }

    const bodyNames: string[] = [];
    const points: THREE.Vector3[] = [];
    for (let i = 1; i < engine.stats.nbody; i++) {
      try {
        const b = engine.data.body(i);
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
    else center.set(0, 0, 0.6);

    let radius = 0.6;
    points.forEach((p) => {
      radius = Math.max(radius, p.distanceTo(center));
    });
    this.radius = Math.min(Math.max(radius, 0.6), 2.5);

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

    this.rootName =
      pickBody(["pelvis", "base", "torso", "trunk", "chassis", "body"], true) ??
      bodyNames[0] ??
      null;
    this.headName = pickBody(["head"], true);

    this.sceneCam = new THREE.PerspectiveCamera(50, 16 / 9, 0.02, this.radius * 24);
    this.sceneCam.up.set(0, 0, 1);
    this.sceneCam.position.set(
      center.x + this.radius * 1.6,
      center.y - this.radius * 1.6,
      center.z + this.radius * 0.6,
    );
    this.sceneCam.lookAt(center);

    this.egoCam = new THREE.PerspectiveCamera(62, 16 / 9, 0.01, this.radius * 16);
    this.egoCam.up.set(0, 0, 1);
  }

  attach(canvas: HTMLCanvasElement, view: RenderView): void {
    const existing = this.renderers.get(view);
    if (existing) {
      if (existing.canvas === canvas) return;
      existing.renderer.dispose();
    }
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setClearColor(this.bg, 1);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.95;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderers.set(view, { renderer, canvas });
    this.resize();
  }

  resize(): void {
    for (const [view, { renderer, canvas }] of this.renderers) {
      const parent = canvas.parentElement;
      const w = parent?.clientWidth || canvas.clientWidth;
      const h = parent?.clientHeight || canvas.clientHeight;
      if (!w || !h) continue;
      renderer.setSize(w, h, false);
      const cam = view === "scene" ? this.sceneCam : this.egoCam;
      cam.aspect = w / h;
      cam.updateProjectionMatrix();
    }
  }

  syncFromEngine(): void {
    const e = this.engine;
    e.updateScene();

    for (let i = 0; i < e.geomCount; i++) {
      const sg = e.geomAt(i);
      if (!sg || sg.objtype !== this.geomObjType) continue;
      const obj = this.objectByGeom.get(sg.objid);
      if (!obj) continue;
      const p = sg.pos;
      const m = sg.mat;
      this.matrix.set(
        m[0], m[1], m[2], p[0],
        m[3], m[4], m[5], p[1],
        m[6], m[7], m[8], p[2],
        0, 0, 0, 1,
      );
      obj.position.setFromMatrixPosition(this.matrix);
      obj.quaternion.setFromRotationMatrix(this.matrix);
    }

    const base = this.rootName ? e.bodyPose(this.rootName) : null;
    if (base) {
      const [bx, by, bz] = base.pos;
      this.camTarget.set(bx, by, bz + 0.15);
      this.sceneCam.position.set(
        bx + this.radius * 1.7,
        by - this.radius * 1.7,
        Math.max(0.9, bz + this.radius * 0.7),
      );
      this.sceneCam.lookAt(this.camTarget);
    }

    const head = this.headName ? e.bodyPose(this.headName) : null;
    if (head) {
      const [hx, hy, hz] = head.pos;
      const hm = head.mat;
      this.ax.set(hm[0], hm[3], hm[6]);
      this.az.set(hm[2], hm[5], hm[8]);
      this.eye.set(
        hx + this.ax.x * 0.12 + this.az.x * 0.02,
        hy + this.ax.y * 0.12 + this.az.y * 0.02,
        hz + this.ax.z * 0.12 + this.az.z * 0.02,
      );
      this.egoCam.position.copy(this.eye);
      this.lookAt.set(
        hx + this.ax.x * 1.2 - this.az.x * 0.08,
        hy + this.ax.y * 1.2 - this.az.y * 0.08,
        hz + this.ax.z * 1.2 - this.az.z * 0.08,
      );
      this.egoCam.lookAt(this.lookAt);
    } else if (base) {
      const [x, y, z] = base.pos;
      const m = base.mat;
      this.ax.set(m[0], m[3], m[6]);
      this.ay.set(m[1], m[4], m[7]);
      this.az.set(m[2], m[5], m[8]);
      this.eye.set(
        x - this.ax.x * this.radius * 0.5 + this.ay.x * this.radius * 0.35 + this.az.x * this.radius * 0.85,
        y - this.ax.y * this.radius * 0.5 + this.ay.y * this.radius * 0.35 + this.az.y * this.radius * 0.85,
        z - this.ax.z * this.radius * 0.5 + this.ay.z * this.radius * 0.35 + this.az.z * this.radius * 0.85,
      );
      this.egoCam.position.copy(this.eye);
      this.lookAt.set(
        x + this.ax.x * this.radius * 1.2 - this.az.x * this.radius * 0.25,
        y + this.ax.y * this.radius * 1.2 - this.az.y * this.radius * 0.25,
        z + this.ax.z * this.radius * 1.2 - this.az.z * this.radius * 0.25,
      );
      this.egoCam.lookAt(this.lookAt);
    }
  }

  render(): void {
    const s = this.renderers.get("scene");
    if (s) s.renderer.render(this.scene, this.sceneCam);
    const e = this.renderers.get("ego");
    if (e) e.renderer.render(this.scene, this.egoCam);
  }

  dispose(): void {
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    });
    for (const { renderer } of this.renderers.values()) {
      renderer.dispose();
    }
    this.renderers.clear();
  }
}
