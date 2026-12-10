import { fetchWithCache } from "../sim/assetCache";
import type { PolicyCapabilities } from "./protocol";

export const G1_SDK_29_JOINTS = [
  "left_hip_pitch",
  "left_hip_roll",
  "left_hip_yaw",
  "left_knee",
  "left_ankle",
  "left_ankle_roll",
  "right_hip_pitch",
  "right_hip_roll",
  "right_hip_yaw",
  "right_knee",
  "right_ankle",
  "right_ankle_roll",
  "waist_yaw",
  "waist_roll",
  "waist_pitch",
  "left_shoulder_pitch",
  "left_shoulder_roll",
  "left_shoulder_yaw",
  "left_elbow",
  "left_wrist_roll",
  "left_wrist_pitch",
  "left_wrist_yaw",
  "right_shoulder_pitch",
  "right_shoulder_roll",
  "right_shoulder_yaw",
  "right_elbow",
  "right_wrist_roll",
  "right_wrist_pitch",
  "right_wrist_yaw",
] as const;

export const BUILTIN_G1_ONNX_URL = "/policies/g1_velocity/policy.onnx";

export type ObsTermName =
  | "base_ang_vel"
  | "projected_gravity"
  | "commands"
  | "height_command"
  | "dof_pos"
  | "dof_vel"
  | "actions";

export interface ObsTermSpec {
  name: ObsTermName;
  scale: number | number[];
  historyLength?: number;
}

export function normalizeObsTermName(raw: string): ObsTermName | null {
  const n = raw.trim().toLowerCase();
  if (n === "base_ang_vel" || n === "ang_vel") return "base_ang_vel";
  if (n === "projected_gravity" || n === "gravity") return "projected_gravity";
  if (n === "commands" || n === "velocity_commands" || n === "base_velocity" || n === "cmd_vel") {
    return "commands";
  }
  if (
    n === "height_command" ||
    n === "base_height" ||
    n === "base_height_command" ||
    n === "height_cmd"
  ) {
    return "height_command";
  }
  if (n === "dof_pos" || n === "joint_pos_rel" || n === "joint_pos") return "dof_pos";
  if (n === "dof_vel" || n === "joint_vel_rel" || n === "joint_vel") return "dof_vel";
  if (n === "actions" || n === "last_action" || n === "last_actions") return "actions";
  return null;
}

export interface VelocityPolicyConfig {
  /** Schema A (Unitree RL Lab): index permutation from SDK order -> policy NN order */
  jointIdsMap: number[];
  /** Schema B (v2.1 deploy.yaml): explicit joint names in policy NN output order */
  jointNames?: string[];
  robotType?: string;
  policyFile?: string;
  defaultJointPos: number[];
  /** PD gains: in Schema A indexed by SDK order; in Schema B (`kps`/`kds`) indexed by `jointNames` policy order */
  stiffness: number[];
  damping: number[];
  gainsInPolicyOrder?: boolean;
  scale: number[];
  offset: number[];
  historyLength: number;
  obsOrder: ObsTermSpec[];
  stepDt: number;
  linVelX: [number, number];
  linVelY: [number, number];
  angVelZ: [number, number];
  heightDefault?: number;
  heightMoving?: number;
  heightRange?: [number, number];
  heightPresets?: { id: string; label: string; height: number }[];
}

export const DEFAULT_OBS_ORDER: ObsTermSpec[] = [
  { name: "base_ang_vel", scale: 0.2 },
  { name: "projected_gravity", scale: 1.0 },
  { name: "commands", scale: [1.0, 1.0, 1.0] },
  { name: "dof_pos", scale: 1.0 },
  { name: "dof_vel", scale: 0.05 },
  { name: "actions", scale: 1.0 },
];

// Matches public/policies/g1_velocity/deploy.yaml (Unitree RL Lab 29-DoF G1 velocity policy)
export const DEFAULT_G1_VELOCITY_CONFIG: VelocityPolicyConfig = {
  jointIdsMap: [
    0, 6, 12, 1, 7, 13, 2, 8, 14, 3, 9, 15, 22, 4, 10, 16, 23, 5, 11, 17, 24, 18, 25, 19, 26, 20,
    27, 21, 28,
  ],
  defaultJointPos: [
    -0.1, -0.1, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.3, 0.3, 0.3, 0.3, -0.2, -0.2, 0.25, -0.25,
    0.0, 0.0, 0.0, 0.0, 0.97, 0.97, 0.15, -0.15, 0.0, 0.0, 0.0, 0.0,
  ],
  stiffness: [
    100, 100, 100, 150, 40, 40, 100, 100, 100, 150, 40, 40, 200, 200, 200, 40, 40, 40, 40, 40, 40,
    40, 40, 40, 40, 40, 40, 40, 40,
  ],
  damping: [
    2, 2, 2, 4, 2, 2, 2, 2, 2, 4, 2, 2, 5, 5, 5, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10,
    10, 10,
  ],
  gainsInPolicyOrder: false,
  scale: new Array(29).fill(0.25),
  offset: [
    -0.1, -0.1, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.3, 0.3, 0.3, 0.3, -0.2, -0.2, 0.25, -0.25,
    0.0, 0.0, 0.0, 0.0, 0.97, 0.97, 0.15, -0.15, 0.0, 0.0, 0.0, 0.0,
  ],
  historyLength: 5,
  obsOrder: DEFAULT_OBS_ORDER.map((o) => ({ ...o })),
  stepDt: 0.02,
  linVelX: [-0.5, 1.0],
  linVelY: [-0.3, 0.3],
  angVelZ: [-0.6, 0.6],
};

/**
 * 归一化关节名称，兼容 IsaacLab `_joint` 后缀、Unitree SDK `ankle` / `ankle_pitch` 等命名差异
 */
export function normalizeJointName(raw: string): string {
  let n = raw.trim().toLowerCase().replace(/_joint$/, "");
  if (/^(left|right)_ankle$/.test(n)) {
    n = `${n}_pitch`;
  }
  return n;
}

function extractNumberArray(yamlText: string, key: string): number[] | null {
  // 1. Inline list: key: [1.0, 2.0, ...]
  const re = new RegExp(`(?:^|\\n)\\s*${key}\\s*:\\s*\\[([\\s\\S]*?)\\]`);
  const match = yamlText.match(re);
  if (match) {
    const nums = match[1]
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (nums.length > 0) return nums;
  }
  // 2. Block list:
  // key:
  // - 1.0
  // - 2.0
  const lines = yamlText.split(/\r?\n/);
  const keyRe = new RegExp(`^(\\s*)${key}\\s*:\\s*(?:#.*)?$`);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(keyRe);
    if (!m) continue;
    const baseIndent = m[1].length;
    const nums: number[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const indent = line.length - line.trimStart().length;
      if (indent < baseIndent || (indent === baseIndent && !trimmed.startsWith("-"))) break;
      const itemMatch = line.match(/^\s*-\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*(?:#.*)?$/);
      if (itemMatch) {
        const val = Number(itemMatch[1]);
        if (Number.isFinite(val)) nums.push(val);
      } else {
        break;
      }
    }
    if (nums.length > 0) return nums;
  }
  return null;
}

function extractNumber(yamlText: string, key: string): number | null {
  const re = new RegExp(`(?:^|\\n)\\s*${key}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`);
  const match = yamlText.match(re);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) ? n : null;
}

function extractString(yamlText: string, key: string): string | null {
  const re = new RegExp(`(?:^|\\n)\\s*${key}\\s*:\\s*["']?([^"'\\n#]+?)["']?\\s*(?:#.*)?(?:\\n|$)`);
  const match = yamlText.match(re);
  return match ? match[1].trim() : null;
}

function extractStringList(yamlText: string, key: string, topLevelOnly = false): string[] | null {
  const indentPat = topLevelOnly ? "" : "\\s*";
  // Inline list: key: ["a", "b"]
  const inlineRe = new RegExp(`(?:^|\\n)${indentPat}${key}\\s*:\\s*\\[([\\s\\S]*?)\\]`);
  const inlineMatch = yamlText.match(inlineRe);
  if (inlineMatch) {
    const items = inlineMatch[1]
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
    if (items.length > 0) return items;
  }
  // Block list:
  // key:
  //   - "a"
  //   - "b"
  const lines = yamlText.split(/\r?\n/);
  const keyRe = new RegExp(`^(${indentPat})${key}\\s*:\\s*(?:#.*)?$`);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(keyRe);
    if (!m) continue;
    const baseIndent = m[1].length;
    const items: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const indent = line.length - line.trimStart().length;
      if (indent <= baseIndent && !line.trimStart().startsWith("-")) break;
      const itemMatch = line.match(/^\s*-\s*["']?([^"'#\n]+?)["']?\s*(?:#.*)?$/);
      if (itemMatch) items.push(itemMatch[1].trim());
      else break;
    }
    return items.length > 0 ? items : null;
  }
  return null;
}

function parseObsOrderYaml(yamlText: string): ObsTermSpec[] | null {
  // Support inline shorthand list: obs_order: [base_ang_vel, projected_gravity, ...]
  const inlineMatch = yamlText.match(/^\s*obs_order\s*:\s*\[([^\]]+)\]/m);
  if (inlineMatch) {
    const specs: ObsTermSpec[] = [];
    for (const raw of inlineMatch[1].split(",")) {
      const cleaned = raw.trim().replace(/^["']|["']$/g, "");
      const canon = normalizeObsTermName(cleaned);
      if (canon) specs.push({ name: canon, scale: 1.0 });
    }
    if (specs.length > 0) return specs;
  }
  const lines = yamlText.split(/\r?\n/);
  const idx = lines.findIndex((l) => /^\s*obs_order\s*:/.test(l));
  if (idx < 0) return null;
  const specs: ObsTermSpec[] = [];
  for (let i = idx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!line.trimStart().startsWith("-")) break;
    const nameMatch = line.match(/name\s*:\s*["']?([a-zA-Z0-9_]+)["']?/);
    if (!nameMatch) {
      const bareMatch = line.match(/^\s*-\s*["']?([a-zA-Z0-9_]+)["']?\s*(?:#.*)?$/);
      if (bareMatch) {
        const canon = normalizeObsTermName(bareMatch[1]);
        if (canon) specs.push({ name: canon, scale: 1.0 });
      }
      continue;
    }
    const canon = normalizeObsTermName(nameMatch[1]);
    if (!canon) continue;
    const arrScale = line.match(/scale\s*:\s*\[([^\]]+)\]/);
    const numScale = line.match(/scale\s*:\s*(-?\d+(?:\.\d+)?)/);
    let scale: number | number[] = 1.0;
    if (arrScale) {
      scale = arrScale[1]
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n));
    } else if (numScale) {
      scale = Number(numScale[1]);
    }
    const histMatch = line.match(/history_length\s*:\s*(\d+)/);
    const historyLength = histMatch ? Math.max(1, Number(histMatch[1])) : undefined;
    specs.push({ name: canon, scale, ...(historyLength ? { historyLength } : {}) });
  }
  return specs.length > 0 ? specs : null;
}

/**
 * 解析 Unitree RL Lab 原生 `observations:` 映射块，按声明顺序提取每一项的名称、scale 与 history_length
 */
function parseObservationsBlockYaml(yamlText: string): ObsTermSpec[] | null {
  const lines = yamlText.split(/\r?\n/);
  const obsHeaderIdx = lines.findIndex((l) => /^observations\s*:\s*(?:#.*)?$/.test(l));
  if (obsHeaderIdx < 0) return null;

  // Collect term blocks (direct children of top-level `observations:`)
  const termStarts: { name: string; indent: number; lineIdx: number }[] = [];
  let childIndent: number | null = null;
  for (let i = obsHeaderIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) break; // next top-level key
    if (childIndent === null) childIndent = indent;
    if (indent === childIndent) {
      const m = trimmed.match(/^([a-zA-Z0-9_]+)\s*:\s*(?:#.*)?$/);
      if (m) {
        termStarts.push({ name: m[1], indent, lineIdx: i });
      }
    }
  }
  if (termStarts.length === 0) return null;

  const specs: ObsTermSpec[] = [];
  for (let k = 0; k < termStarts.length; k++) {
    const start = termStarts[k];
    const endLine = k + 1 < termStarts.length ? termStarts[k + 1].lineIdx : lines.length;
    // Slice block until next top-level key or next term
    const blockLines: string[] = [];
    for (let j = start.lineIdx + 1; j < endLine; j++) {
      const l = lines[j];
      const trimmed = l.trim();
      if (trimmed && !trimmed.startsWith("#") && l.length - l.trimStart().length === 0) break;
      blockLines.push(l);
    }
    const blockText = blockLines.join("\n");
    const canon = normalizeObsTermName(start.name);
    if (!canon) continue;

    const scaleArr = extractNumberArray(blockText, "scale");
    const scaleNum = extractNumber(blockText, "scale");
    const scale: number | number[] = scaleArr ?? scaleNum ?? 1.0;
    const histLen = extractNumber(blockText, "history_length");
    specs.push({
      name: canon,
      scale,
      ...(histLen && histLen >= 1 ? { historyLength: Math.round(histLen) } : {}),
    });
  }
  return specs.length > 0 ? specs : null;
}

function parseBaseHeightCommand(yamlText: string): {
  defaultHeight?: number;
  movingHeight?: number;
  range?: [number, number];
} {
  const lines = yamlText.split(/\r?\n/);
  const idx = lines.findIndex((l) => /^\s+base_height\s*:\s*(?:#.*)?$/.test(l));
  if (idx < 0) return {};
  const baseIndent = lines[idx].length - lines[idx].trimStart().length;
  const subLines: string[] = [];
  for (let i = idx + 1; i < lines.length; i++) {
    const l = lines[i];
    const trimmed = l.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = l.length - l.trimStart().length;
    if (indent <= baseIndent) break;
    subLines.push(l);
  }
  const block = subLines.join("\n");
  const defaultHeight = extractNumber(block, "default") ?? undefined;
  const movingHeight = extractNumber(block, "moving") ?? undefined;
  const rangeArr = extractNumberArray(block, "range");
  const range: [number, number] | undefined =
    rangeArr && rangeArr.length >= 2 ? [rangeArr[0], rangeArr[1]] : undefined;
  return { defaultHeight, movingHeight, range };
}

function toFixedArray(val: number | number[], len: number): number[] {
  if (Array.isArray(val)) {
    if (val.length >= len) return val.slice(0, len);
    return [...val, ...new Array(len - val.length).fill(val[val.length - 1] ?? 0)];
  }
  return new Array(len).fill(val);
}

function parseManifestPresets(text: string): { id: string; label: string; value: number }[] | null {
  const clean = (s: string) => s.trim().replace(/^["']|["']$/g, "");
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const arr = parsed.presets;
    if (!Array.isArray(arr)) return null;
    const out = arr
      .map((entry) => {
        const o = entry as Record<string, unknown>;
        return {
          id: clean(String(o.id ?? "")),
          label: clean(String(o.label ?? o.id ?? "")),
          value: Number(o.height),
        };
      })
      .filter((e) => e.id && Number.isFinite(e.value));
    return out.length ? out : null;
  } catch {
    /* YAML below */
  }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^presets:\s*(?:#.*)?$/.test(l));
  if (start < 0) return null;
  const out: { id: string; label: string; value: number }[] = [];
  let cur: Record<string, string> | null = null;
  const flush = () => {
    if (!cur) return;
    const value = Number(cur.height);
    if (cur.id && Number.isFinite(value))
      out.push({ id: cur.id, label: cur.label || cur.id, value });
    cur = null;
  };
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\S/.test(line)) break;
    const flow = line.match(/^\s*-\s*\{(.*)\}\s*$/);
    if (flow) {
      flush();
      cur = {};
      for (const pair of flow[1].split(",")) {
        const kv = pair.split(":");
        if (kv.length >= 2) cur[kv[0].trim()] = kv.slice(1).join(":");
      }
      flush();
      continue;
    }
    const head = line.match(/^\s*-\s*id\s*:\s*(.+?)\s*$/);
    if (head) {
      flush();
      cur = { id: clean(head[1]) };
      continue;
    }
    const kv = line.match(/^\s+(id|label|height)\s*:\s*(.+?)\s*$/);
    if (kv && cur) cur[kv[1]] = clean(kv[2]);
  }
  flush();
  return out.length ? out : null;
}

export function deriveCapabilities(config: VelocityPolicyConfig): PolicyCapabilities {
  const range = config.heightRange ?? null;
  const heightDefault = config.heightDefault ?? 0.78;
  const inRange = (h: number) => (range ? Math.min(range[1], Math.max(range[0], h)) : h);
  const presets = config.heightPresets?.length
    ? config.heightPresets.map((p) => ({ ...p, height: inRange(p.height) }))
    : range && range[1] - range[0] > 0.05
      ? [
          { id: "stand", label: "站立", height: inRange(heightDefault) },
          { id: "half", label: "半蹲", height: inRange(Math.round(((range[0] + range[1]) / 2) * 100) / 100) },
          { id: "squat", label: "深蹲", height: range[0] },
        ]
      : [];
  return {
    heightRange: range,
    heightDefault,
    velRanges: {
      x: [...config.linVelX] as [number, number],
      y: [...config.linVelY] as [number, number],
      yaw: [...config.angVelZ] as [number, number],
    },
    presets,
  };
}

/**
 * 解析 deploy.yaml / deploy.json，同时兼容：
 * - v2.1 标准 Schema（joint_names / default_angles / kps / kds / action_scale / obs_order）
 * - Unitree RL Lab Schema（joint_ids_map / default_joint_pos / stiffness / damping / history_length）
 */
export function parseDeployConfig(text?: string): VelocityPolicyConfig {
  const base: VelocityPolicyConfig = {
    ...DEFAULT_G1_VELOCITY_CONFIG,
    jointIdsMap: [...DEFAULT_G1_VELOCITY_CONFIG.jointIdsMap],
    defaultJointPos: [...DEFAULT_G1_VELOCITY_CONFIG.defaultJointPos],
    stiffness: [...DEFAULT_G1_VELOCITY_CONFIG.stiffness],
    damping: [...DEFAULT_G1_VELOCITY_CONFIG.damping],
    scale: [...DEFAULT_G1_VELOCITY_CONFIG.scale],
    offset: [...DEFAULT_G1_VELOCITY_CONFIG.offset],
    obsOrder: DEFAULT_OBS_ORDER.map((o) => ({ ...o })),
    linVelX: [...DEFAULT_G1_VELOCITY_CONFIG.linVelX],
    linVelY: [...DEFAULT_G1_VELOCITY_CONFIG.linVelY],
    angVelZ: [...DEFAULT_G1_VELOCITY_CONFIG.angVelZ],
  };
  if (!text?.trim()) return base;

  const manifestPresets = parseManifestPresets(text);
  if (manifestPresets)
    base.heightPresets = manifestPresets.map((p) => ({ id: p.id, label: p.label, height: p.value }));

  // 1. Try JSON first
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (Array.isArray(parsed.joint_names)) {
      const names = parsed.joint_names.map(String);
      const dof = names.length;
      base.jointNames = names;
      base.jointIdsMap = Array.from({ length: dof }, (_, i) => i);
      base.gainsInPolicyOrder = true;
      base.historyLength = typeof parsed.history_length === "number" ? parsed.history_length : 1;
      if (Array.isArray(parsed.default_angles)) {
        base.defaultJointPos = parsed.default_angles.map(Number);
        base.offset = [...base.defaultJointPos];
      }
      if (Array.isArray(parsed.kps)) base.stiffness = parsed.kps.map(Number);
      if (Array.isArray(parsed.kds)) base.damping = parsed.kds.map(Number);
      if (typeof parsed.action_scale === "number") base.scale = toFixedArray(parsed.action_scale, dof);
      if (Array.isArray(parsed.action_scale)) base.scale = parsed.action_scale.map(Number);
      if (typeof parsed.control_dt === "number") base.stepDt = parsed.control_dt;
      if (Array.isArray(parsed.obs_order)) {
        base.obsOrder = parsed.obs_order as ObsTermSpec[];
      }
      return base;
    }
    if (Array.isArray(parsed.joint_ids_map)) base.jointIdsMap = parsed.joint_ids_map.map(Number);
    if (Array.isArray(parsed.default_joint_pos))
      base.defaultJointPos = parsed.default_joint_pos.map(Number);
    if (Array.isArray(parsed.stiffness)) base.stiffness = parsed.stiffness.map(Number);
    if (Array.isArray(parsed.damping)) base.damping = parsed.damping.map(Number);
    if (Array.isArray(parsed.scale)) base.scale = parsed.scale.map(Number);
    if (Array.isArray(parsed.offset)) base.offset = parsed.offset.map(Number);
    if (typeof parsed.history_length === "number") base.historyLength = parsed.history_length;
    if (typeof parsed.step_dt === "number") base.stepDt = parsed.step_dt;
    return base;
  } catch {
    /* fall through to YAML parsing */
  }

  // 2. YAML: detect v2.1 top-level `joint_names` schema first (ignoring regex wildcards like `.*` in Unitree RL Lab)
  const rawJointNames = extractStringList(text, "joint_names", true);
  const jointNames =
    rawJointNames && !(rawJointNames.length === 1 && /[*?$^]/.test(rawJointNames[0]))
      ? rawJointNames
      : null;
  const robotType = extractString(text, "robot_type") ?? undefined;
  const policyFile = extractString(text, "policy_file") ?? undefined;
  if (robotType) base.robotType = robotType;
  if (policyFile) base.policyFile = policyFile;

  if (jointNames && jointNames.length > 0) {
    const dof = jointNames.length;
    base.jointNames = jointNames;
    base.jointIdsMap = Array.from({ length: dof }, (_, i) => i);
    base.gainsInPolicyOrder = true;

    const defaultAngles = extractNumberArray(text, "default_angles");
    const kps = extractNumberArray(text, "kps");
    const kds = extractNumberArray(text, "kds");
    const actionScaleArr = extractNumberArray(text, "action_scale");
    const actionScaleNum = extractNumber(text, "action_scale");
    const controlDt = extractNumber(text, "control_dt") ?? extractNumber(text, "step_dt");
    const historyLength = extractNumber(text, "history_length");
    const obsOrder = parseObsOrderYaml(text);

    base.defaultJointPos = defaultAngles ? toFixedArray(defaultAngles, dof) : new Array(dof).fill(0);
    base.offset = [...base.defaultJointPos];
    base.stiffness = kps ? toFixedArray(kps, dof) : new Array(dof).fill(60);
    base.damping = kds ? toFixedArray(kds, dof) : new Array(dof).fill(2.5);
    base.scale = actionScaleArr
      ? toFixedArray(actionScaleArr, dof)
      : toFixedArray(actionScaleNum ?? 0.25, dof);
    base.stepDt = controlDt && controlDt > 0 ? controlDt : 0.02;
    base.historyLength = historyLength && historyLength >= 1 ? Math.round(historyLength) : 1;
    if (obsOrder) base.obsOrder = obsOrder;
    return base;
  }

  // 3. YAML: Unitree RL Lab native schema
  const jointIdsMap = extractNumberArray(text, "joint_ids_map");
  const defaultJointPos = extractNumberArray(text, "default_joint_pos");
  const stiffness = extractNumberArray(text, "stiffness");
  const damping = extractNumberArray(text, "damping");
  const offset = extractNumberArray(text, "offset");
  const actionsIdx = text.indexOf("actions:");
  const obsIdx = text.indexOf("observations:");
  const actionSection =
    actionsIdx >= 0 ? text.slice(actionsIdx, obsIdx > actionsIdx ? obsIdx : undefined) : text;
  const scale = extractNumberArray(actionSection, "scale");
  const stepDt = extractNumber(text, "step_dt");
  const historyLength = extractNumber(text, "history_length");
  const linVelX = extractNumberArray(text, "lin_vel_x");
  const linVelY = extractNumberArray(text, "lin_vel_y");
  const angVelZ = extractNumberArray(text, "ang_vel_z");
  const obsFromBlock = parseObservationsBlockYaml(text);
  const baseHeight = parseBaseHeightCommand(text);

  if (jointIdsMap) base.jointIdsMap = jointIdsMap;
  if (defaultJointPos) base.defaultJointPos = defaultJointPos;
  if (stiffness) base.stiffness = stiffness;
  if (damping) base.damping = damping;
  if (scale) base.scale = scale;
  if (offset) base.offset = offset;
  if (stepDt && stepDt > 0) base.stepDt = stepDt;
  if (historyLength && historyLength >= 1) base.historyLength = Math.round(historyLength);
  if (obsFromBlock) base.obsOrder = obsFromBlock;
  if (linVelX && linVelX.length === 2) base.linVelX = [linVelX[0], linVelX[1]];
  if (linVelY && linVelY.length === 2) base.linVelY = [linVelY[0], linVelY[1]];
  if (angVelZ && angVelZ.length === 2) base.angVelZ = [angVelZ[0], angVelZ[1]];
  if (baseHeight.defaultHeight !== undefined) base.heightDefault = baseHeight.defaultHeight;
  if (baseHeight.movingHeight !== undefined) base.heightMoving = baseHeight.movingHeight;
  if (baseHeight.range !== undefined) base.heightRange = baseHeight.range;
  return base;
}

type OrtModule = {
  env: {
    wasm: {
      wasmPaths: string;
      numThreads: number;
      proxy: boolean;
    };
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => {
    data: Float32Array;
    dims: readonly number[];
  };
  InferenceSession: {
    create: (
      buffer: Uint8Array,
      options?: Record<string, unknown>,
    ) => Promise<{
      inputNames: readonly string[];
      outputNames: readonly string[];
      run: (
        feeds: Record<string, unknown>,
      ) => Promise<Record<string, { data: Float32Array; dims: readonly number[] }>>;
      release?: () => Promise<void>;
    }>;
  };
};

let ortPromise: Promise<OrtModule> | null = null;

async function loadOrtRuntime(): Promise<OrtModule> {
  if (!ortPromise) {
    ortPromise = (async () => {
      const origin = typeof globalThis.location !== "undefined" ? globalThis.location.origin : "";
      const modUrl = origin ? `${origin}/ort/ort.wasm.min.mjs` : "/ort/ort.wasm.min.mjs";
      const ort = (await import(
        /* webpackIgnore: true */ /* turbopackIgnore: true */ modUrl
      )) as OrtModule;
      ort.env.wasm.wasmPaths = origin ? `${origin}/ort/` : "/ort/";
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      return ort;
    })().catch((err) => {
      ortPromise = null;
      throw err;
    });
  }
  return ortPromise;
}

function scaleVec(raw: number[], specScale: number | number[]): Float32Array {
  const out = new Float32Array(raw.length);
  if (Array.isArray(specScale)) {
    for (let i = 0; i < raw.length; i++) {
      out[i] = raw[i] * (specScale[i] ?? specScale[specScale.length - 1] ?? 1.0);
    }
  } else {
    for (let i = 0; i < raw.length; i++) {
      out[i] = raw[i] * specScale;
    }
  }
  return out;
}

export class LocalOnnxPolicy {
  readonly config: VelocityPolicyConfig;
  readonly kp: Float32Array;
  readonly kd: Float32Array;
  readonly dof: number;

  private readonly ort: OrtModule;
  private readonly session: Awaited<ReturnType<OrtModule["InferenceSession"]["create"]>>;
  private readonly inputName: string;
  private readonly outputName: string;
  private readonly order: Int32Array;
  private readonly defaultPos: Float32Array;
  private readonly scale: Float32Array;
  private readonly offset: Float32Array;
  private readonly history: Float32Array[][];
  private readonly historyLen: number;
  private readonly inputBuf: Float32Array;
  private readonly lastAction: Float32Array;
  private startQ: Float32Array | null = null;
  private frames = 0;

  private constructor(
    ort: OrtModule,
    session: Awaited<ReturnType<OrtModule["InferenceSession"]["create"]>>,
    config: VelocityPolicyConfig,
  ) {
    this.ort = ort;
    this.session = session;
    this.config = config;
    this.dof = config.jointNames ? config.jointNames.length : config.jointIdsMap.length;
    this.order = Int32Array.from(config.jointIdsMap);
    this.defaultPos = Float32Array.from(config.defaultJointPos);
    this.kp = Float32Array.from(config.stiffness);
    this.kd = Float32Array.from(config.damping);
    this.scale = Float32Array.from(config.scale);
    this.offset = Float32Array.from(config.offset);
    this.historyLen = Math.max(1, config.historyLength);
    this.history = Array.from({ length: config.obsOrder.length }, () => []);

    let totalInputDim = 0;
    for (const term of config.obsOrder) {
      const hLen = Math.max(1, term.historyLength ?? this.historyLen);
      if (
        term.name === "base_ang_vel" ||
        term.name === "projected_gravity" ||
        term.name === "commands"
      ) {
        totalInputDim += 3 * hLen;
      } else if (term.name === "height_command") {
        totalInputDim += 1 * hLen;
      } else {
        totalInputDim += this.dof * hLen;
      }
    }
    this.inputBuf = new Float32Array(totalInputDim);
    this.lastAction = new Float32Array(this.dof);
    this.inputName = session.inputNames[0];
    this.outputName = session.outputNames[0];
  }

  static async create(opts: {
    modelBytes?: ArrayBuffer | Uint8Array;
    policyUrl?: string;
    configText?: string;
  }): Promise<LocalOnnxPolicy> {
    const config = parseDeployConfig(opts.configText);
    const ort = await loadOrtRuntime();
    let bytes: Uint8Array;
    if (opts.modelBytes) {
      bytes =
        opts.modelBytes instanceof Uint8Array
          ? opts.modelBytes
          : new Uint8Array(opts.modelBytes);
    } else {
      const origin = typeof globalThis.location !== "undefined" ? globalThis.location.origin : "";
      const path = opts.policyUrl || BUILTIN_G1_ONNX_URL;
      const url = path.startsWith("http") ? path : `${origin}${path}`;
      const buf = await fetchWithCache(url);
      bytes = new Uint8Array(buf);
    }

    const session = await ort.InferenceSession.create(bytes, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    return new LocalOnnxPolicy(ort, session, config);
  }

  reset(): void {
    for (const h of this.history) h.length = 0;
    this.lastAction.fill(0);
    this.startQ = null;
    this.frames = 0;
  }

  async step(
    obs: {
      orientation: [number, number, number, number]; // [x, y, z, w]
      gyro: [number, number, number];
      q: Float32Array; // already ordered matching `boundMotors`
      dq: Float32Array;
    },
    command: [number, number, number],
    heightOverride?: number | null,
  ): Promise<{ qDes: Float32Array; inferMs: number }> {
    const t0 = performance.now();
    const [x, y, z, w] = obs.orientation;
    const gravity = [2 * (w * y - x * z), -2 * (w * x + y * z), 2 * (x * x + y * y) - 1];

    const qRel = new Array<number>(this.dof);
    const dqOrdered = new Array<number>(this.dof);
    for (let i = 0; i < this.dof; i++) {
      const idx = this.order[i];
      qRel[i] = obs.q[idx] - this.defaultPos[i];
      dqOrdered[i] = obs.dq[idx];
    }

    const isMoving = Math.hypot(command[0], command[1], command[2]) > 0.05;
    const autoHeight = isMoving
      ? (this.config.heightMoving ?? this.config.heightDefault ?? 0.75)
      : (this.config.heightDefault ?? 0.78);
    const range = this.config.heightRange;
    const heightCmd =
      heightOverride != null
        ? range
          ? Math.min(range[1], Math.max(range[0], heightOverride))
          : heightOverride
        : autoHeight;

    const terms: Float32Array[] = this.config.obsOrder.map((spec) => {
      switch (spec.name) {
        case "base_ang_vel":
          return scaleVec([obs.gyro[0], obs.gyro[1], obs.gyro[2]], spec.scale);
        case "projected_gravity":
          return scaleVec(gravity, spec.scale);
        case "commands":
          return scaleVec([command[0], command[1], command[2]], spec.scale);
        case "height_command":
          return scaleVec([heightCmd], spec.scale);
        case "dof_pos":
          return scaleVec(qRel, spec.scale);
        case "dof_vel":
          return scaleVec(dqOrdered, spec.scale);
        case "actions":
          return scaleVec(Array.from(this.lastAction), spec.scale);
      }
    });

    for (let t = 0; t < terms.length; t++) {
      const hLen = Math.max(1, this.config.obsOrder[t].historyLength ?? this.historyLen);
      const buf = this.history[t];
      if (buf.length === 0) {
        for (let k = 0; k < hLen; k++) {
          buf.push(new Float32Array(terms[t]));
        }
      } else {
        buf.shift();
        buf.push(terms[t]);
      }
    }

    let cursor = 0;
    for (let t = 0; t < terms.length; t++) {
      const hLen = Math.max(1, this.config.obsOrder[t].historyLength ?? this.historyLen);
      const buf = this.history[t];
      for (let k = 0; k < hLen; k++) {
        this.inputBuf.set(buf[k], cursor);
        cursor += buf[k].length;
      }
    }

    const tensor = new this.ort.Tensor("float32", this.inputBuf, [1, this.inputBuf.length]);
    const results = await this.session.run({ [this.inputName]: tensor });
    const rawOut = results[this.outputName]?.data;
    if (!rawOut || rawOut.length < this.dof) {
      throw new Error(
        `ONNX 策略输出维度不匹配：期望 ${this.dof}，实际 ${rawOut ? rawOut.length : 0}`,
      );
    }

    for (let i = 0; i < this.dof; i++) {
      const val = rawOut[i];
      if (!Number.isFinite(val)) {
        throw new Error("ONNX 策略输出包含 NaN/Inf，已自动回退安全站立。");
      }
      this.lastAction[i] = val;
    }

    const qTarget = new Float32Array(this.dof);
    for (let i = 0; i < this.dof; i++) {
      const sdkIdx = this.order[i];
      qTarget[sdkIdx] = this.lastAction[i] * this.scale[i] + this.offset[i];
    }

    if (!this.startQ) {
      this.startQ = new Float32Array(obs.q);
    }
    this.frames += 1;
    const weight = Math.min(1.0, this.frames / 20);
    const qDes = new Float32Array(this.dof);
    for (let i = 0; i < this.dof; i++) {
      qDes[i] = this.startQ[i] * (1 - weight) + qTarget[i] * weight;
    }

    return { qDes, inferMs: performance.now() - t0 };
  }

  async dispose(): Promise<void> {
    if (this.session.release) {
      await this.session.release();
    }
  }
}
