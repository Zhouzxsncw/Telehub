export const armJoints = [
  "shoulder_pitch",
  "shoulder_roll",
  "shoulder_yaw",
  "elbow",
  "wrist_roll",
  "wrist_pitch",
  "wrist_yaw",
] as const;

export type ArmSide = "left" | "right";
export type RobotModel = "g1-full" | "g1-body" | "go2" | "h1";
export type PolicyMode = "pd" | "onnx";
export type PolicyState = "idle" | "loading" | "ready" | "error";

export type ArmMotor = `${ArmSide}_${(typeof armJoints)[number]}`;

export interface StoredScenePayload {
  entry: string;
  files: { path: string; data: Uint8Array }[];
}

export interface MeshGeometry {
  positions: Float32Array;
  triangles: Uint32Array;
}

export interface VisualGeom {
  kind: "mesh" | "plane" | "box" | "sphere" | "cylinder" | "capsule" | "ellipsoid";
  mesh: number;
  size: [number, number, number];
  rgba: [number, number, number, number];
}

export interface PolicyCapabilities {
  heightRange: [number, number] | null;
  heightDefault: number;
  velRanges: { x: [number, number]; y: [number, number]; yaw: [number, number] };
  presets: { id: string; label: string; height: number }[];
}

export interface SimFrame {
  transforms: Float32Array;
  time: number;
  pelvisHeight: number;
  pelvisX: number;
  pelvisY: number;
  headingDegrees: number;
  arms: Partial<Record<ArmMotor, { angle: number; offset: number }>>;
  contacts: number;
  harness: boolean;
  running: boolean;
  policyMode: PolicyMode;
  policyState: PolicyState;
  policyName: string;
  inferMs: number;
  velCmd: [number, number, number];
}

export type SimCommand =
  | {
      type: "load";
      file: File | null;
      robotModel?: RobotModel;
      storedScene?: StoredScenePayload | null;
      autoLoadBuiltinOnnx?: boolean;
    }
  | {
      type: "policy-load";
      mode: PolicyMode;
      policyUrl?: string;
      modelBytes?: ArrayBuffer;
      configText?: string;
      policyName?: string;
    }
  | { type: "vel-cmd"; vx: number; vy: number; wz: number }
  | { type: "height-cmd"; height: number | null }
  | { type: "arm-drive"; motor: ArmMotor; direction: -1 | 0 | 1 }
  | { type: "arm-center" }
  | { type: "run"; running: boolean }
  | { type: "toggle-harness" }
  | { type: "reset" };

export type SimEvent =
  | {
      type: "ready";
      version: string;
      actuatorCount: number;
      g1: boolean;
      supportsHarness: boolean;
      customRobotNotice?: string;
      meshes: MeshGeometry[];
      geoms: VisualGeom[];
    }
  | { type: "frame"; frame: SimFrame }
  | { type: "policy-capabilities"; capabilities: PolicyCapabilities | null }
  | { type: "policy-error"; message: string }
  | { type: "error"; message: string };
