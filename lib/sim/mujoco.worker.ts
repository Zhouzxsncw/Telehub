import { fetchWithCache } from "./assetCache";
import { SimEngine, type SimAssetFiles } from "./engine";
import { PRACTICE_LIMITS, PracticeController } from "./practice";
import type {
  GeomDescriptor,
  MeshDescriptor,
  SceneDescriptor,
  WorkerFrame,
  WorkerInMsg,
  WorkerOutMsg,
} from "./workerProtocol";

const ctx = self as unknown as {
  postMessage: (msg: WorkerOutMsg, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent<WorkerInMsg>) => void) | null;
};

let engine: SimEngine | null = null;
let controller: PracticeController | null = null;
let rootName: string | null = null;
let headName: string | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let lastCmdSeq = 0;
let estopped = false;
let lastTickMs = 0;
let lastStateEmitMs = 0;

function post(msg: WorkerOutMsg, transfer?: Transferable[]) {
  ctx.postMessage(msg, transfer);
}

function mat3ToQuat(
  m00: number, m01: number, m02: number,
  m10: number, m11: number, m12: number,
  m20: number, m21: number, m22: number,
  out: Float32Array,
  offset: number,
): void {
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    out[offset + 3] = 0.25 / s;
    out[offset + 0] = (m21 - m12) * s;
    out[offset + 1] = (m02 - m20) * s;
    out[offset + 2] = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m00 - m11 - m22);
    out[offset + 3] = (m21 - m12) / s;
    out[offset + 0] = 0.25 * s;
    out[offset + 1] = (m01 + m10) / s;
    out[offset + 2] = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m00 - m22);
    out[offset + 3] = (m02 - m20) / s;
    out[offset + 0] = (m01 + m10) / s;
    out[offset + 1] = 0.25 * s;
    out[offset + 2] = (m12 + m21) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m00 - m11);
    out[offset + 3] = (m10 - m01) / s;
    out[offset + 0] = (m02 + m20) / s;
    out[offset + 1] = (m12 + m21) / s;
    out[offset + 2] = 0.25 * s;
  }
}

function buildSceneDescriptor(eng: SimEngine): {
  desc: SceneDescriptor;
  transfer: Transferable[];
} {
  const model = eng.model;
  const geoms: GeomDescriptor[] = [];
  const meshMap = new Map<number, MeshDescriptor>();
  const transfer: Transferable[] = [];

  for (let gid = 0; gid < model.ngeom; gid++) {
    const g = model.geom(gid);
    const type = Number(g.type);
    if (!Number.isFinite(type)) continue;
    if (Number(g.group) === 3) continue;
    const size = Array.from(g.size as ArrayLike<number>);
    const rgba = Array.from(g.rgba as ArrayLike<number>);
    const dataid = Number(g.dataid);
    geoms.push({
      gid,
      type,
      size: [size[0] ?? 0, size[1] ?? 0, size[2] ?? 0],
      rgba: [rgba[0] ?? 0.7, rgba[1] ?? 0.7, rgba[2] ?? 0.7, rgba[3] ?? 1],
      dataid,
    });

    if (type === 7 && dataid >= 0 && dataid < model.nmesh && !meshMap.has(dataid)) {
      const vertNum = Number(model.mesh_vertnum[dataid]);
      const vertAdr = Number(model.mesh_vertadr[dataid]) * 3;
      const faceNum = Number(model.mesh_facenum[dataid]);
      const faceAdr = Number(model.mesh_faceadr[dataid]) * 3;
      if (vertNum > 0 && faceNum > 0) {
        const rawVerts = model.mesh_vert as Float32Array | Float64Array | number[];
        const rawFaces = model.mesh_face as Int32Array | Uint32Array | number[];
        const verts = new Float32Array(rawVerts.slice(vertAdr, vertAdr + vertNum * 3));
        const indices = new Uint32Array(rawFaces.slice(faceAdr, faceAdr + faceNum * 3));
        meshMap.set(dataid, { meshId: dataid, verts, indices });
        transfer.push(verts.buffer, indices.buffer);
      }
    }
  }

  const bodyNames: string[] = [];
  const points: [number, number, number][] = [];
  for (let i = 1; i < eng.stats.nbody; i++) {
    try {
      const b = eng.data.body(i);
      if (b?.name) bodyNames.push(b.name);
      const p = b.xpos as ArrayLike<number>;
      points.push([p[0] ?? 0, p[1] ?? 0, p[2] ?? 0]);
    } catch {
      /* skip */
    }
  }

  let cx = 0;
  let cy = 0;
  let cz = 0;
  if (points.length) {
    for (const [x, y, z] of points) {
      cx += x;
      cy += y;
      cz += z;
    }
    cx /= points.length;
    cy /= points.length;
    cz /= points.length;
  } else {
    cz = 0.6;
  }

  let radius = 0.6;
  for (const [x, y, z] of points) {
    const d = Math.hypot(x - cx, y - cy, z - cz);
    if (d > radius) radius = d;
  }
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

  rootName =
    pickBody(["pelvis", "base", "torso", "trunk", "chassis", "body"], true) ??
    bodyNames[0] ??
    null;
  headName = pickBody(["head"], true);

  return {
    desc: {
      ngeom: model.ngeom,
      geoms,
      meshes: Array.from(meshMap.values()),
      center: [cx, cy, cz],
      radius,
      hasRoot: rootName !== null,
      hasHead: headName !== null,
    },
    transfer,
  };
}

function extractFrame(eng: SimEngine): { frame: WorkerFrame; transfer: Transferable[] } {
  const ngeom = eng.stats.ngeom;
  const rawXpos = eng.data.geom_xpos as ArrayLike<number>;
  const rawXmat = eng.data.geom_xmat as ArrayLike<number>;

  const xpos = new Float32Array(ngeom * 3);
  const xquat = new Float32Array(ngeom * 4);
  for (let i = 0; i < ngeom; i++) {
    const pOff = i * 3;
    xpos[pOff] = rawXpos[pOff] ?? 0;
    xpos[pOff + 1] = rawXpos[pOff + 1] ?? 0;
    xpos[pOff + 2] = rawXpos[pOff + 2] ?? 0;

    const mOff = i * 9;
    mat3ToQuat(
      rawXmat[mOff] ?? 1, rawXmat[mOff + 1] ?? 0, rawXmat[mOff + 2] ?? 0,
      rawXmat[mOff + 3] ?? 0, rawXmat[mOff + 4] ?? 1, rawXmat[mOff + 5] ?? 0,
      rawXmat[mOff + 6] ?? 0, rawXmat[mOff + 7] ?? 0, rawXmat[mOff + 8] ?? 1,
      xquat,
      i * 4,
    );
  }

  const transfer: Transferable[] = [xpos.buffer, xquat.buffer];

  const base = rootName ? eng.bodyPose(rootName) : null;
  const rootPos = base ? new Float32Array(base.pos) : null;
  const rootMat = base ? new Float32Array(base.mat) : null;
  if (rootPos && rootMat) transfer.push(rootPos.buffer, rootMat.buffer);

  const head = headName ? eng.bodyPose(headName) : null;
  const headPos = head ? new Float32Array(head.pos) : null;
  const headMat = head ? new Float32Array(head.mat) : null;
  if (headPos && headMat) transfer.push(headPos.buffer, headMat.buffer);

  return {
    frame: {
      xpos,
      xquat,
      rootPos,
      rootMat,
      headPos,
      headMat,
      simTime: eng.time,
    },
    transfer,
  };
}

function cleanup() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  engine?.dispose();
  engine = null;
  controller = null;
  rootName = null;
  headName = null;
}

async function handleInit(msg: Extract<WorkerInMsg, { type: "init" }>) {
  cleanup();
  try {
    let files: SimAssetFiles;
    if (msg.mjbUrl) {
      const origin = typeof globalThis.location !== "undefined" ? globalThis.location.origin : "";
      const url = msg.mjbUrl.startsWith("http") ? msg.mjbUrl : `${origin}${msg.mjbUrl}`;
      post({ type: "progress", phase: "downloading", loaded: 0, total: 0 });
      const buf = await fetchWithCache(url, {
        onProgress: (loaded, total) => {
          post({ type: "progress", phase: "downloading", loaded, total });
        },
      });
      files = {
        entry: "model.v1.mjb",
        files: [],
        mjb: new Uint8Array(buf),
      };
    } else if (msg.asset) {
      files = msg.asset;
    } else {
      throw new Error("缺少仿真资产");
    }

    post({ type: "progress", phase: "compiling" });
    const eng = await SimEngine.create(files);
    engine = eng;
    controller = msg.staticPreview ? null : new PracticeController(eng, msg.limits ?? PRACTICE_LIMITS);

    const { desc, transfer: descTransfer } = buildSceneDescriptor(eng);
    const { frame: initFrame, transfer: frameTransfer } = extractFrame(eng);

    post({ type: "progress", phase: "ready" });
    post(
      {
        type: "ready",
        stats: eng.stats,
        sceneDesc: desc,
        initFrame,
      },
      [...descTransfer, ...frameTransfer],
    );

    if (msg.staticPreview) {
      return;
    }

    lastTickMs = performance.now();
    lastStateEmitMs = 0;

    timer = setInterval(() => {
      if (!engine || !controller) return;
      const now = performance.now();
      const dt = Math.min((now - lastTickMs) / 1000, 0.05);
      lastTickMs = now;

      const state = controller.step(dt, lastCmdSeq, estopped, now);
      const { frame, transfer } = extractFrame(engine);
      post({ type: "frame", frame }, transfer);

      if (now - lastStateEmitMs >= 50) {
        lastStateEmitMs = now;
        post({ type: "state", payload: state });
      }
    }, 16);
  } catch (err) {
    cleanup();
    post({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

ctx.onmessage = (ev: MessageEvent<WorkerInMsg>) => {
  const msg = ev.data;
  switch (msg.type) {
    case "init":
      void handleInit(msg);
      break;
    case "cmd":
      lastCmdSeq += 1;
      controller?.enqueueCmd(msg.payload);
      break;
    case "motion": {
      if (!controller) return;
      if (msg.action === "cancel") {
        controller.cancelMotion();
        return;
      }
      const res = controller.startMotion(msg.clipId, msg.blendSec ?? 0.5, (id, status) => {
        post({ type: "event", event: "motion_done", data: { clip_id: id, status } });
      });
      if (res.ok) {
        post({
          type: "event",
          event: "motion_started",
          data: { clip_id: msg.clipId, duration_sec: res.durationSec },
        });
      } else {
        post({
          type: "event",
          event: "motion_rejected",
          data: { clip_id: msg.clipId, reason: res.reason },
        });
      }
      break;
    }
    case "fsm": {
      if (estopped) {
        post({
          type: "fsmAck",
          payload: {
            reqId: msg.reqId,
            ok: false,
            code: "ESTOP_LATCHED",
            message: "急停已锁存，请先复位",
          },
        });
        return;
      }
      const res = controller?.requestFsm(msg.target) ?? {
        ok: false,
        code: "INTERNAL",
        message: "仿真未就绪",
      };
      post({ type: "fsmAck", payload: { reqId: msg.reqId, ...res } });
      break;
    }
    case "reset":
      controller?.reset();
      post({ type: "event", event: "sim_reset_done" });
      break;
    case "estop":
      estopped = msg.latched;
      break;
    case "latency":
      controller?.setSimulatedLatency(msg.ms);
      break;
    case "dispose":
      cleanup();
      break;
  }
};
