export type Action =
  | "deadman"
  | "speedUp"
  | "speedDown"
  | "fsmDamp"
  | "fsmStand"
  | "fsmWalk"
  | "estop"
  | "release";

export const PAD = {
  deadman: 4,
  fsmStand: 0,
  fsmDamp: 1,
  fsmWalk: 2,
  estop: 3,
  speedUp: 12,
  speedDown: 13,
  release: 9,
} as const;

export const AXES = { vy: 0, vx: 1, wz: 2 } as const;

export const KEYS = {
  deadman: " ",
  fwd: "w",
  back: "s",
  left: "q",
  right: "e",
  turnL: "a",
  turnR: "d",
  fsmDamp: "z",
  fsmStand: "x",
  fsmWalk: "c",
  estop: "escape",
} as const;

export const ESTOP_HOLD_MS = 1000;

export const MAPPING: [string, string][] = [
  ["左摇杆 ↑↓ / W S", "底盘前进 / 后退 (vx)"],
  ["左摇杆 ←→ / Q E", "底盘左 / 右移 (vy)"],
  ["右摇杆 ←→ / A D", "底盘左 / 右转 (wz)"],
  ["LB / 空格（按住）", "使能（deadman）"],
  ["D-pad ↑↓ / 1 2 3", "速度档切换（慢 / 中 / 快）"],
  ["B A X / Z X C", "FSM 阻尼 / 站立 / 行走"],
  ["Y 长按 1s / Esc", "急停（立即）"],
  ["Menu", "释放控制权"],
];
