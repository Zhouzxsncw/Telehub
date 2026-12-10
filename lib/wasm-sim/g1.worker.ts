/// <reference lib="webworker" />

import { loadMujocoRuntime } from "../sim/engine";
import {
  BUILTIN_G1_ONNX_URL,
  G1_SDK_29_JOINTS,
  LocalOnnxPolicy,
  deriveCapabilities,
  normalizeJointName,
} from "./onnxPolicy";
import {
  armJoints,
  type ArmMotor,
  type MeshGeometry,
  type PolicyMode,
  type PolicyState,
  type RobotModel,
  type SimCommand,
  type SimEvent,
  type StoredScenePayload,
  type VisualGeom,
} from "./protocol";
import { compileScene, prepareScene } from "./scene-source";

declare const self: DedicatedWorkerGlobalScope;

const legGains: Record<string, [number, number, number]> = {
  hip_pitch: [-0.1, 100, 2.5],
  hip_roll: [0, 100, 2.5],
  hip_yaw: [0, 100, 2.5],
  knee: [0.3, 150, 4],
  ankle_pitch: [-0.2, 40, 2],
  ankle_roll: [0, 40, 2],
};
const armKp: Record<string, number> = {
  shoulder_pitch: 40,
  shoulder_roll: 40,
  shoulder_yaw: 20,
  elbow: 40,
};
const dt = 0.002;
const armSpeed = 0.45;
const armOffsetLimit = 0.45;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function send(event: SimEvent, transfer: Transferable[] = []) {
  self.postMessage(event, transfer);
}

async function init(
  file: File | null,
  robotModel: RobotModel = "g1-full",
  storedScene?: StoredScenePayload | null,
  autoLoadBuiltinOnnx = true,
) {
  const [mj, source] = await Promise.all([
    loadMujocoRuntime(),
    prepareScene(file, robotModel, storedScene),
  ]);
  const model = compileScene(mj, source);
  const data = new mj.MjData(model);
  const names = (kind: number, index: number) => mj.mj_id2name(model, kind, index);

  const g1Root = mj.mj_name2id(model, mj.mjtObj.mjOBJ_JOINT.value, "floating_base_joint");
  const g1Torso = mj.mj_name2id(model, mj.mjtObj.mjOBJ_BODY.value, "torso_link");
  const g1 =
    g1Torso >= 0 && g1Root >= 0 && model.jnt_type[g1Root] === mj.mjtJoint.mjJNT_FREE.value;
  const rootId = g1
    ? g1Root
    : Array.from({ length: model.njnt }, (_, id) => id).find(
        (id) => model.jnt_type[id] === mj.mjtJoint.mjJNT_FREE.value,
      ) ?? -1;
  const supportsHarness =
    rootId >= 0 && (g1 || robotModel === "go2" || robotModel === "h1");
  const baseQ = supportsHarness ? model.jnt_qposadr[rootId] : 0;
  const baseV = supportsHarness ? model.jnt_dofadr[rootId] : 0;
  const baseBody = supportsHarness ? model.jnt_bodyid[rootId] : -1;
  const torsoId = g1 ? g1Torso : baseBody;
  const homeKey = mj.mj_name2id(model, mj.mjtObj.mjOBJ_KEY.value, "home");
  const spawnSiteId = mj.mj_name2id(model, mj.mjtObj.mjOBJ_SITE.value, "robot_spawn");
  const customRobotNotice =
    source.customRobot && !g1
      ? "检测到非标准机器人本体，已启用本地 PD 自由游玩模式并禁用内置 WBC 策略。"
      : undefined;
  if (supportsHarness) model.opt.timestep = dt;
  if (!g1 && supportsHarness && homeKey >= 0) mj.mj_resetDataKeyframe(model, data, homeKey);
  const stepMs = model.opt.timestep * 1000;
  const velocityBuffer = new mj.DoubleBuffer(6);
  const anchor = new Float64Array(3);

  const pd = Array.from({ length: supportsHarness ? model.nu : 0 }, (_, actuator) => {
    const name = names(mj.mjtObj.mjOBJ_ACTUATOR.value, actuator) ?? "";
    const joint = model.actuator_trnid[2 * actuator];
    const qpos = model.jnt_qposadr[joint];
    const qvel = model.jnt_dofadr[joint];
    const limb = name.replace(/^(left|right)_/, "");
    let gains = legGains[limb];
    if (name.startsWith("waist_")) gains = [0, 200, 5];
    if (limb.startsWith("wrist_")) gains = [0, 10, 0.5];
    if (limb in armKp) gains = [0, armKp[limb], limb === "shoulder_yaw" ? 1 : 1.5];
    if (!g1) {
      gains = [
        data.qpos[qpos],
        robotModel === "go2" ? 50 : 120,
        robotModel === "go2" ? 3 : 4,
      ];
    }
    const [target, kp, kd] = gains ?? [0, 0, 0];
    const min = model.actuator_ctrlrange[2 * actuator];
    const max = model.actuator_ctrlrange[2 * actuator + 1];
    return { name, actuator, joint, qpos, qvel, target, kp, kd, min, max };
  });

  // Resolve 29-DoF G1 SDK hardware order motors (for G1 ONNX policies)
  const g1SdkMotors = g1
    ? G1_SDK_29_JOINTS.map((jointName) =>
        pd.find(
          (motor) =>
            motor.name ===
            (/^(left|right)_ankle$/.test(jointName) ? `${jointName}_pitch` : jointName),
        ),
      )
    : [];
  const hasAll29G1Motors = g1SdkMotors.length === 29 && g1SdkMotors.every(Boolean);

  const armMotors = new Map<
    ArmMotor,
    { qpos: number; min: number; max: number; offset: number; goal: number }
  >();
  for (const side of ["left", "right"] as const) {
    for (const joint of armJoints) {
      const name: ArmMotor = `${side}_${joint}`;
      const motor = pd.find((candidate) => candidate.name === name);
      if (!motor || motor.joint < 0) continue;
      const limited = model.jnt_limited[motor.joint];
      armMotors.set(name, {
        qpos: motor.qpos,
        min: limited ? model.jnt_range[2 * motor.joint] : -Infinity,
        max: limited ? model.jnt_range[2 * motor.joint + 1] : Infinity,
        offset: 0,
        goal: 0,
      });
    }
  }

  const geomIds: number[] = [];
  const geoms: VisualGeom[] = [];
  const meshes: MeshGeometry[] = [];
  const meshMap = new Map<number, number>();
  const vertices: Float32Array = model.mesh_vert;
  const faces: Int32Array = model.mesh_face;
  const transfer: Transferable[] = [];
  const kinds = new Map<number, VisualGeom["kind"]>([
    [mj.mjtGeom.mjGEOM_MESH.value, "mesh"],
    [mj.mjtGeom.mjGEOM_PLANE.value, "plane"],
    [mj.mjtGeom.mjGEOM_BOX.value, "box"],
    [mj.mjtGeom.mjGEOM_SPHERE.value, "sphere"],
    [mj.mjtGeom.mjGEOM_CYLINDER.value, "cylinder"],
    [mj.mjtGeom.mjGEOM_CAPSULE.value, "capsule"],
    [mj.mjtGeom.mjGEOM_ELLIPSOID.value, "ellipsoid"],
  ]);

  const isRobotPart = (body: number) => {
    while (body > 0) {
      if (body === baseBody) return true;
      body = model.body_parentid[body];
    }
    return false;
  };

  for (let id = 0; id < model.ngeom; id++) {
    const kind = kinds.get(model.geom_type[id]);
    const meshId = model.geom_dataid[id];
    if (!kind || (isRobotPart(model.geom_bodyid[id]) && model.geom_group[id] !== (g1 ? 1 : 2))) {
      continue;
    }
    if (kind === "mesh" && meshId < 0) continue;
    if (kind === "mesh" && !meshMap.has(meshId)) {
      const firstVertex = model.mesh_vertadr[meshId];
      const firstFace = model.mesh_faceadr[meshId];
      const positions = Float32Array.from(
        vertices.subarray(3 * firstVertex, 3 * (firstVertex + model.mesh_vertnum[meshId])),
      );
      const triangles = Uint32Array.from(
        faces.subarray(3 * firstFace, 3 * (firstFace + model.mesh_facenum[meshId])),
      );
      meshMap.set(meshId, meshes.length);
      meshes.push({ positions, triangles });
      transfer.push(positions.buffer, triangles.buffer);
    }
    geomIds.push(id);
    const material = model.geom_matid[id];
    const [r, g, b, a] =
      material >= 0
        ? model.mat_rgba.subarray(4 * material, 4 * material + 4)
        : model.geom_rgba.subarray(4 * id, 4 * id + 4);
    const [x, y, z] = model.geom_size.subarray(3 * id, 3 * id + 3);
    geoms.push({ kind, mesh: meshMap.get(meshId) ?? -1, size: [x, y, z], rgba: [r, g, b, a] });
  }

  let harness = supportsHarness;
  let policyMode: PolicyMode = "pd";
  let policyState: PolicyState = "idle";
  let policyName = "本地 PD 站立";
  let onnxPolicy: LocalOnnxPolicy | null = null;
  let onnxMotorList: typeof pd = [];
  let onnxTargets = new Map<number, { qDes: number; kp: number; kd: number }>();
  let inferMs = 0;
  let inferring = false;
  let policySteps = 0;
  let policyLoadGen = 0;

  let cmdVx = 0;
  let cmdVy = 0;
  let cmdWz = 0;
  let heightOverride: number | null = null;
  let lastCmd: [number, number, number] = [0, 0, 0];

  function clearCommandOverrides() {
    heightOverride = null;
  }
  let armDrive: Extract<SimCommand, { type: "arm-drive" }> | null = null;

  function clearArmControl() {
    armDrive = null;
    for (const arm of armMotors.values()) {
      arm.goal = 0;
      arm.offset = 0;
    }
  }

  async function unloadPolicy() {
    policyLoadGen += 1;
    const prev = onnxPolicy;
    onnxPolicy = null;
    onnxMotorList = [];
    onnxTargets.clear();
    inferring = false;
    inferMs = 0;
    policySteps = 0;
    policyMode = "pd";
    policyState = "idle";
    policyName = "本地 PD 站立";
    clearCommandOverrides();
    send({ type: "policy-capabilities", capabilities: null });
    if (prev) {
      await prev.dispose().catch(() => {});
    }
  }

  async function loadPolicy(opts: {
    mode: PolicyMode;
    policyUrl?: string;
    modelBytes?: ArrayBuffer;
    configText?: string;
    policyName?: string;
  }) {
    if (opts.mode === "pd") {
      await unloadPolicy();
      publish();
      return;
    }

    const gen = ++policyLoadGen;
    policyMode = "onnx";
    policyState = "loading";
    policyName = opts.policyName || "内置 G1 速度策略 (ONNX)";
    onnxTargets.clear();
    inferring = false;
    policySteps = 0;
    publish();

    try {
      const next = await LocalOnnxPolicy.create({
        modelBytes: opts.modelBytes,
        policyUrl: opts.policyUrl ?? BUILTIN_G1_ONNX_URL,
        configText: opts.configText,
      });
      if (gen !== policyLoadGen) {
        await next.dispose().catch(() => {});
        return;
      }

      // Bind policy DoF to actuators (supports deploy.yaml `joint_names` auto-remapping!)
      let boundMotors: typeof pd = [];
      if (next.config.jointNames && next.config.jointNames.length > 0) {
        const missing: string[] = [];
        for (const rawName of next.config.jointNames) {
          const norm = normalizeJointName(rawName);
          const match = pd.find((m) => {
            const actNorm = normalizeJointName(m.name);
            const jntName = names(mj.mjtObj.mjOBJ_JOINT.value, m.joint) ?? "";
            const jntNorm = normalizeJointName(jntName);
            return actNorm === norm || jntNorm === norm;
          });
          if (!match) missing.push(rawName);
          else boundMotors.push(match);
        }
        if (missing.length > 0) {
          await next.dispose().catch(() => {});
          throw new Error(
            `deploy.yaml 关节名无法在当前模型中匹配（缺失 ${missing.length} 项，如 ${missing.slice(0, 3).join(", ")}）`,
          );
        }
      } else if (g1 && hasAll29G1Motors && next.dof === 29) {
        boundMotors = g1SdkMotors as typeof pd;
      } else if (pd.length >= next.dof) {
        boundMotors = pd.slice(0, next.dof);
      } else {
        await next.dispose().catch(() => {});
        throw new Error(
          `策略动作维度 (${next.dof}) 与当前模型执行器数量 (${pd.length}) 不匹配。`,
        );
      }

      const prev = onnxPolicy;
      onnxPolicy = next;
      onnxMotorList = boundMotors;
      policyState = "ready";
      policySteps = 10; // trigger immediately on next tick
      clearCommandOverrides();
      send({ type: "policy-capabilities", capabilities: deriveCapabilities(next.config) });
      if (prev) {
        await prev.dispose().catch(() => {});
      }
      publish();
    } catch (err) {
      if (gen !== policyLoadGen) return;
      policyMode = "pd";
      policyState = "error";
      onnxPolicy = null;
      onnxMotorList = [];
      onnxTargets.clear();
      const msg = err instanceof Error ? err.message : String(err);
      clearCommandOverrides();
      send({ type: "policy-capabilities", capabilities: null });
      send({ type: "policy-error", message: msg });
      publish();
    }
  }

  function triggerOnnxStep() {
    if (!onnxPolicy || policyState !== "ready" || inferring) return;
    const activePolicy = onnxPolicy;
    const motors = onnxMotorList;
    const dof = activePolicy.dof;
    const q = new Float32Array(dof);
    const dq = new Float32Array(dof);
    for (let i = 0; i < dof; i++) {
      q[i] = data.qpos[motors[i].qpos];
      dq[i] = data.qvel[motors[i].qvel];
    }
    const orientation: [number, number, number, number] = [
      data.qpos[baseQ + 4],
      data.qpos[baseQ + 5],
      data.qpos[baseQ + 6],
      data.qpos[baseQ + 3],
    ];
    const gyro: [number, number, number] = [
      data.qvel[baseV + 3],
      data.qvel[baseV + 4],
      data.qvel[baseV + 5],
    ];
    const [vxLo, vxHi] = activePolicy.config.linVelX;
    const [vyLo, vyHi] = activePolicy.config.linVelY;
    const [wzLo, wzHi] = activePolicy.config.angVelZ;
    const command: [number, number, number] = harness
      ? [0, 0, 0]
      : [clamp(cmdVx, vxLo, vxHi), clamp(cmdVy, vyLo, vyHi), clamp(cmdWz, wzLo, wzHi)];
    lastCmd = command;

    inferring = true;
    policySteps = 0;
    void activePolicy
      .step({ orientation, gyro, q, dq }, command, heightOverride)
      .then(({ qDes, inferMs: dtMs }) => {
        if (onnxPolicy !== activePolicy) return;
        inferMs = dtMs;
        const nextMap = new Map<number, { qDes: number; kp: number; kd: number }>();
        for (let i = 0; i < dof; i++) {
          nextMap.set(motors[i].actuator, {
            qDes: qDes[i],
            kp: activePolicy.kp[i],
            kd: activePolicy.kd[i],
          });
        }
        onnxTargets = nextMap;
        inferring = false;
      })
      .catch((err) => {
        if (onnxPolicy !== activePolicy) return;
        inferring = false;
        policyMode = "pd";
        policyState = "error";
        onnxTargets.clear();
        clearCommandOverrides();
        send({ type: "policy-capabilities", capabilities: null });
        send({
          type: "policy-error",
          message: err instanceof Error ? err.message : String(err),
        });
        publish();
      });
  }

  let running = false;
  let timer: number | undefined;
  let pending = 0;
  let lastTick = 0;
  let lastFrame = 0;

  function reset() {
    mj.mj_resetData(model, data);
    if (!g1 && supportsHarness && homeKey >= 0) mj.mj_resetDataKeyframe(model, data, homeKey);
    if (g1) {
      data.qpos[baseQ + 2] -= 0.008;
      for (const motor of pd) data.qpos[motor.qpos] = motor.target;
    }
    if (supportsHarness && spawnSiteId >= 0) {
      const sx = model.site_pos[3 * spawnSiteId];
      const sy = model.site_pos[3 * spawnSiteId + 1];
      const sz = model.site_pos[3 * spawnSiteId + 2];
      if (Number.isFinite(sx) && Number.isFinite(sy) && Number.isFinite(sz)) {
        data.qpos[baseQ] = sx;
        data.qpos[baseQ + 1] = sy;
        data.qpos[baseQ + 2] = sz;
      }
    }
    mj.mj_forward(model, data);
    if (supportsHarness) anchor.set(data.xpos.subarray(torsoId * 3, torsoId * 3 + 3));
    harness = supportsHarness;
    cmdVx = 0;
    cmdVy = 0;
    cmdWz = 0;
    clearArmControl();
    onnxTargets.clear();
    onnxPolicy?.reset();
    policySteps = 10;
    pending = 0;
    lastTick = performance.now();
  }

  function step() {
    if (!supportsHarness) {
      mj.mj_step(model, data);
      return;
    }
    const wrench = data.xfrc_applied.subarray(torsoId * 6, torsoId * 6 + 6);
    if (harness) {
      mj.mj_objectVelocity(model, data, mj.mjtObj.mjOBJ_BODY.value, torsoId, velocityBuffer, 0);
      const velocity = velocityBuffer.GetView();
      const xyz = data.xpos.subarray(torsoId * 3, torsoId * 3 + 3);
      const [w, x, y, z] = data.xquat.subarray(torsoId * 4, torsoId * 4 + 4);
      const length = Math.hypot(x, y, z);
      const scale =
        (w < 0 ? -1 : 1) * (length < 1e-8 ? 2 : (2 * Math.atan2(length, Math.abs(w))) / length);
      const rotation = [x * scale, y * scale, z * scale];
      for (let axis = 0; axis < 3; axis++) {
        wrench[axis] = 10000 * (anchor[axis] - xyz[axis]) - 1000 * velocity[axis + 3];
        wrench[axis + 3] = -1000 * rotation[axis] - 10 * velocity[axis];
      }
    } else {
      wrench.fill(0);
    }

    const allowArmOffset = g1 && policyMode === "onnx" && policyState === "ready";
    if (allowArmOffset && armDrive) {
      const arm = armMotors.get(armDrive.motor);
      if (arm) {
        arm.goal = clamp(
          arm.goal + armDrive.direction * armSpeed * dt,
          -armOffsetLimit,
          armOffsetLimit,
        );
      }
    }

    const { ctrl, qpos, qvel } = data;
    for (const motor of pd) {
      const target = policyMode === "onnx" ? onnxTargets.get(motor.actuator) : undefined;
      let torque = motor.kp * (motor.target - qpos[motor.qpos]) - motor.kd * qvel[motor.qvel];
      if (target) {
        let goal = target.qDes;
        const arm = allowArmOffset ? armMotors.get(motor.name as ArmMotor) : undefined;
        if (arm) {
          arm.offset += clamp(arm.goal - arm.offset, -armSpeed * dt, armSpeed * dt);
          if (arm.offset) goal = clamp(goal + arm.offset, arm.min, arm.max);
        }
        torque = target.kp * (goal - qpos[motor.qpos]) - target.kd * qvel[motor.qvel];
      }
      ctrl[motor.actuator] = clamp(torque, motor.min, motor.max);
    }
    mj.mj_step(model, data);
  }

  function publish() {
    const transforms = new Float32Array(geomIds.length * 12);
    const positions = data.geom_xpos;
    const rotations = data.geom_xmat;
    for (const [index, id] of geomIds.entries()) {
      transforms.set(positions.subarray(3 * id, 3 * id + 3), index * 12);
      transforms.set(rotations.subarray(9 * id, 9 * id + 9), index * 12 + 3);
    }
    const [w, x, y, z] = data.qpos.subarray(baseQ + 3, baseQ + 7);
    const headingDegrees = supportsHarness
      ? (Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) * 180) / Math.PI
      : 0;
    send(
      {
        type: "frame",
        frame: {
          transforms,
          time: data.time,
          pelvisHeight: supportsHarness ? data.qpos[baseQ + 2] : 0,
          pelvisX: supportsHarness ? data.qpos[baseQ] : 0,
          pelvisY: supportsHarness ? data.qpos[baseQ + 1] : 0,
          headingDegrees,
          arms: Object.fromEntries(
            Array.from(armMotors, ([name, arm]) => [
              name,
              { angle: data.qpos[arm.qpos], offset: arm.offset },
            ]),
          ),
          contacts: data.ncon,
          harness,
          running,
          policyMode,
          policyState,
          policyName,
          inferMs,
          velCmd: harness ? [0, 0, 0] : lastCmd,
        },
      },
      [transforms.buffer],
    );
    lastFrame = performance.now();
  }

  function tick() {
    if (!running) return;
    const now = performance.now();
    pending = Math.min(50, pending + now - lastTick);
    lastTick = now;

    while (pending >= stepMs && !inferring) {
      if (policyMode === "onnx" && policyState === "ready" && policySteps >= 10) {
        triggerOnnxStep();
        if (inferring) break;
      }
      step();
      pending -= stepMs;
      if (policyMode === "onnx" && policyState === "ready") {
        policySteps += 1;
      }
    }
    if (now - lastFrame >= 1000 / 50) publish();
    timer = self.setTimeout(tick, 4);
  }

  reset();
  send(
    {
      type: "ready",
      version: mj.mj_versionString(),
      actuatorCount: model.nu,
      g1,
      supportsHarness,
      customRobotNotice,
      meshes,
      geoms,
    },
    transfer,
  );
  publish();

  if (autoLoadBuiltinOnnx && g1 && hasAll29G1Motors) {
    void loadPolicy({
      mode: "onnx",
      policyUrl: BUILTIN_G1_ONNX_URL,
      policyName: "内置 G1 速度策略 (ONNX 29-DoF)",
    });
  }

  self.onmessage = ({ data: command }: MessageEvent<SimCommand>) => {
    if (command.type === "reset") {
      reset();
    }
    if (command.type === "policy-load") {
      void loadPolicy({
        mode: command.mode,
        policyUrl: command.policyUrl,
        modelBytes: command.modelBytes,
        configText: command.configText,
        policyName: command.policyName,
      });
    }
    if (command.type === "vel-cmd") {
      cmdVx = command.vx;
      cmdVy = command.vy;
      cmdWz = command.wz;
    }
    if (command.type === "height-cmd") {
      heightOverride = command.height;
    }
    if (command.type === "arm-drive") {
      armDrive =
        command.direction && g1 && policyMode === "onnx" && policyState === "ready"
          ? command
          : null;
    }
    if (command.type === "arm-center") {
      armDrive = null;
      for (const arm of armMotors.values()) arm.goal = 0;
    }
    if (supportsHarness && command.type === "toggle-harness") {
      harness = !harness;
    }
    if (command.type === "run" && command.running !== running) {
      running = command.running;
      self.clearTimeout(timer);
      pending = 0;
      lastTick = performance.now();
      if (running) tick();
    }
    publish();
  };
}

self.onmessage = ({ data }: MessageEvent<SimCommand>) => {
  if (data.type !== "load") return;
  self.onmessage = null;
  init(data.file, data.robotModel, data.storedScene, data.autoLoadBuiltinOnnx).catch(
    (error: unknown) =>
      send({ type: "error", message: error instanceof Error ? error.message : String(error) }),
  );
};
