import type { MainModule } from "@mujoco/mujoco";
import { fetchWithCache } from "./assetCache";

export type AssetFile = { path: string; data: Uint8Array };
export type SimAssetFiles = { entry: string; files: AssetFile[]; mjb?: Uint8Array };

export type SimStats = {
  nbody: number;
  njnt: number;
  nq: number;
  ngeom: number;
  nmesh: number;
  nu: number;
  timestep: number;
};

const logBuffer: string[] = [];
let runtimePromise: Promise<MainModule> | null = null;

export function loadMujocoRuntime(): Promise<MainModule> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const origin = typeof globalThis.location !== "undefined" ? globalThis.location.origin : "";
      // Served from /public: the module's Node-only `import('module')`
      // cannot be resolved by the bundler.
      const url = origin ? `${origin}/mujoco/mujoco.js` : "/mujoco/mujoco.js";
      const wasmUrl = origin ? `${origin}/mujoco/mujoco.wasm` : "/mujoco/mujoco.wasm";
      const [mod, wasmBuf] = await Promise.all([
        import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url) as Promise<{
          default: (options?: unknown) => Promise<MainModule>;
        }>,
        typeof fetch === "function" ? fetchWithCache(wasmUrl).catch(() => null) : Promise.resolve(null),
      ]);
      return mod.default({
        ...(wasmBuf ? { wasmBinary: new Uint8Array(wasmBuf) } : {}),
        locateFile: (path: string) => (origin ? `${origin}/mujoco/${path}` : `/mujoco/${path}`),
        printErr: (text: string) => {
          logBuffer.push(text);
          if (logBuffer.length > 40) logBuffer.shift();
        },
      });
    })().catch((err) => {
      runtimePromise = null;
      throw err;
    });
  }
  return runtimePromise;
}

export class SimEngine {
  readonly mj: MainModule;
  readonly model: any;
  readonly data: any;
  readonly stats: SimStats;
  readonly ctrlMin: number[];
  readonly ctrlMax: number[];

  private readonly scene: any;
  private readonly option: any;
  private readonly perturb: any;
  private readonly freeCamera: any;
  private readonly vfs: any;

  private constructor(mj: MainModule, vfs: any, model: any) {
    this.mj = mj;
    this.vfs = vfs;
    this.model = model;
    this.data = new mj.MjData(model);
    mj.mj_forward(model, this.data);
    this.scene = new mj.MjvScene(model, 4000);
    this.option = new mj.MjvOption();
    this.perturb = new mj.MjvPerturb();
    this.freeCamera = new mj.MjvCamera();

    const ranges = Array.from(model.actuator_ctrlrange as ArrayLike<number>);
    this.ctrlMin = [];
    this.ctrlMax = [];
    for (let i = 0; i < ranges.length; i += 2) {
      this.ctrlMin.push(ranges[i]);
      this.ctrlMax.push(ranges[i + 1]);
    }

    this.stats = {
      nbody: model.nbody,
      njnt: model.njnt,
      nq: model.nq,
      ngeom: model.ngeom,
      nmesh: model.nmesh,
      nu: model.nu,
      timestep: model.opt.timestep,
    };
  }

  static async create(files: SimAssetFiles): Promise<SimEngine> {
    const mj = await loadMujocoRuntime();
    const vfs = new mj.MjVFS();
    try {
      let model: any;
      if (files.mjb) {
        try {
          mj.FS.mkdir("/working");
        } catch {
          /* directory may already exist */
        }
        const mjbPath = "/working/model.mjb";
        mj.FS.writeFile(mjbPath, files.mjb);
        try {
          model = mj.MjModel.from_binary_path(mjbPath, vfs);
        } finally {
          try {
            mj.FS.unlink(mjbPath);
          } catch {
            /* ignore */
          }
        }
      } else {
        for (const file of files.files) {
          vfs.addBuffer(file.path, file.data);
        }
        model = mj.MjModel.from_xml_path(files.entry, vfs);
      }
      return new SimEngine(mj, vfs, model);
    } catch (err) {
      vfs.delete();
      const tail = logBuffer.slice(-3).join("\n");
      throw new Error(
        `MuJoCo 加载失败：${err instanceof Error ? err.message : String(err)}${tail ? `\n${tail}` : ""}`,
      );
    }
  }

  get qpos(): Float64Array {
    return this.data.qpos as Float64Array;
  }

  get qvel(): Float64Array {
    return this.data.qvel as Float64Array;
  }

  setQpos(index: number, values: ArrayLike<number>): void {
    const q = this.data.qpos as Float64Array;
    const len = Math.min(values.length, q.length - index);
    for (let i = 0; i < len; i++) {
      q[index + i] = values[i];
    }
  }

  zeroQvel(from: number, count: number): void {
    const qv = this.data.qvel as Float64Array;
    const end = Math.min(qv.length, from + count);
    for (let i = Math.max(0, from); i < end; i++) {
      qv[i] = 0;
    }
  }

  forward(): void {
    this.mj.mj_forward(this.model, this.data);
  }

  ctrl(i: number, v: number): void {
    if (i < 0 || i >= this.stats.nu) return;
    this.data.ctrl[i] = v;
  }

  qpos0(): number[] {
    return Array.from(this.model.qpos0 as ArrayLike<number>);
  }

  actuatorNames(): string[] {
    const names: string[] = [];
    for (let i = 0; i < this.stats.nu; i++) {
      try {
        names.push(String(this.model.actuator(i).name ?? ""));
      } catch {
        names.push("");
      }
    }
    return names;
  }

  jointQposAdr(name: string): number {
    for (let i = 0; i < this.stats.njnt; i++) {
      try {
        const j = this.model.joint(i);
        if (String(j.name ?? "") === name) {
          return Number(this.model.jnt_qposadr[i]);
        }
      } catch {
        /* skip */
      }
    }
    return -1;
  }

  freeJointQposAdr(): number {
    const jntType = this.model.jnt_type as ArrayLike<number> | undefined;
    const adr = this.model.jnt_qposadr as ArrayLike<number> | undefined;
    if (!jntType || !adr) return -1;
    for (let i = 0; i < this.stats.njnt; i++) {
      if (Number(jntType[i]) === 0) return Number(adr[i]);
    }
    return -1;
  }

  step(dtSeconds: number, targets?: number[]): void {
    const ts = this.stats.timestep || 0.004;
    const steps = Math.max(1, Math.min(20, Math.round(Math.min(dtSeconds, 0.05) / ts)));
    if (targets && this.stats.nu > 0) {
      for (let i = 0; i < this.stats.nu; i++) {
        this.data.ctrl[i] = targets[i] ?? 0;
      }
    }
    for (let s = 0; s < steps; s++) {
      this.mj.mj_step(this.model, this.data);
    }
  }

  updateScene(): void {
    this.mj.mjv_updateScene(
      this.model,
      this.data,
      this.option,
      this.perturb,
      this.freeCamera,
      this.mj.mjtCatBit.mjCAT_ALL.value,
      this.scene,
    );
  }

  get geomCount(): number {
    return this.scene.ngeom;
  }

  geomAt(index: number): any {
    return this.scene.geoms.get(index);
  }

  get time(): number {
    return this.data.time;
  }

  bodyPose(name: string): { pos: number[]; mat: number[] } | null {
    try {
      const body = this.data.body(name);
      return {
        pos: Array.from(body.xpos as ArrayLike<number>),
        mat: Array.from(body.xmat as ArrayLike<number>),
      };
    } catch {
      return null;
    }
  }

  jointPositions(): number[] {
    return Array.from(this.data.qpos as ArrayLike<number>);
  }

  dispose(): void {
    this.scene.delete();
    this.option.delete();
    this.perturb.delete();
    this.freeCamera.delete();
    this.data.delete();
    this.model.delete();
    this.vfs.delete();
  }
}

export function fileMapFromXml(xml: string, entry: string): SimAssetFiles {
  return {
    entry,
    files: [{ path: entry, data: new TextEncoder().encode(xml) }],
  };
}
