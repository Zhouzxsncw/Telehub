export type Action =
  | "deadman"
  | "speedUp"
  | "speedDown"
  | "fsmDamp"
  | "fsmStand"
  | "fsmWalk"
  | "motionWave"
  | "stop"
  | "estop";

export const PAD = {
  fsmStand: 0, // A
  motionWave: 1, // B: 触发上肢挥手
  fsmWalk: 2, // X
  fsmDamp: 3, // Y
  estopL: 4, // LB (LB+RB 组合急停)
  estopR: 5, // RB
  deadman: 7, // RT (右扳机死人开关, value > 0.5)
  stop: 9, // Start (正常站稳结束会话)
  speedUp: 12, // D-pad ↑ (远程模式切速度档)
  speedDown: 13, // D-pad ↓ (远程模式切速度档)
  dpadUp: 12, // 十字键 ↑ (WASM 右手肘上抬)
  dpadDown: 13, // 十字键 ↓ (WASM 右手肘下放)
  dpadLeft: 14, // 十字键 ← (WASM 右手肘左移)
  dpadRight: 15, // 十字键 → (WASM 右手肘右移)
} as const;

export const AXES = { vy: 0, vx: 1, wz: 2 } as const;

// 对齐 mvp_python_react.md §6.2 键盘调试兜底 + WASM 方向键控右手肘
export const KEYS = {
  deadman: "shift",
  fwd: "w",
  back: "s",
  left: "a",
  right: "d",
  turnL: "q",
  turnR: "e",
  armUp: "arrowup",
  armDown: "arrowdown",
  armLeft: "arrowleft",
  armRight: "arrowright",
  motionWave: " ",
  motionWaveAlt: "b",
  fsmDamp: "z",
  fsmStand: "x",
  fsmWalk: "c",
  estop: "escape",
} as const;

export const DEFAULT_DEADZONE = 0.15;
export const MVP_MAX_SPEED = 0.8;

export const MAPPING: [string, string][] = [
  ["左摇杆 / W A S D", "移动方向 movement 单位向量 + 幅度映射 speed (≤ 0.8 m/s)"],
  ["右摇杆 ←→ / Q E", "转向：积分更新朝向 facing 单位向量"],
  ["十字键 ↑↓←→ / 方向键", "WASM 练手：右手肘关节上下 / 左右控制"],
  ["RT 右扳机 / Shift（按住）", "死人开关（deadman），松开立即回零站立"],
  ["B 键 / Space", "上肢数采回放：挥手（仅停稳站立时有效）"],
  ["Start 键", "正常结束会话（stop：平滑站稳退出，不锁存）"],
  ["LB + RB 组合 / Esc", "物理急停（estop：立即切阻尼并锁存）"],
  ["1 2 3（远程可用 D-pad ↑↓）", "速度上限档（慢 0.3 / 中 0.55 / 快 0.8 m/s）"],
  ["A / X / Y 或 Z X C", "FSM 站立 / 行走 / 阻尼（本地练手切换）"],
];
