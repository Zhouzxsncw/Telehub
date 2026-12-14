export type Action =
  | "deadman"
  | "softPause"
  | "rampConfirm"
  | "motionWave"
  | "estop";

export const LocomotionModeId = {
  IDLE: 0,
  SLOW_WALK: 1,
  WALK: 2,
  RUN: 3,
  IDLE_SQUAT: 4,
  IDLE_KNEEL_TWO_LEGS: 5,
  IDLE_KNEEL: 6,
  IDLE_LYING_FACE_DOWN: 7,
  CRAWLING: 8,
  IDLE_BOXING: 9,
  WALK_BOXING: 10,
  LEFT_PUNCH: 11,
  RIGHT_PUNCH: 12,
  RANDOM_PUNCH: 13,
  ELBOW_CRAWLING: 14,
  LEFT_HOOK: 15,
  RIGHT_HOOK: 16,
  FORWARD_JUMP: 17,
  STEALTH_WALK: 18,
  INJURED_WALK: 19,
  LEDGE_WALKING: 20,
  OBJECT_CARRYING: 21,
  STEALTH_WALK_2: 22,
  HAPPY_DANCE_WALK: 23,
  ZOMBIE_WALK: 24,
  GUN_WALK: 25,
  SCARE_WALK: 26,
} as const;

export const LOCOMOTION_MODE_NAMES: Record<number, string> = {
  0: "IDLE",
  1: "SLOW_WALK",
  2: "WALK",
  3: "RUN",
  4: "IDLE_SQUAT",
  5: "IDLE_KNEEL_TWO_LEGS",
  6: "IDLE_KNEEL",
  7: "IDLE_LYING_FACE_DOWN",
  8: "CRAWLING",
  9: "IDLE_BOXING",
  10: "WALK_BOXING",
  11: "LEFT_PUNCH",
  12: "RIGHT_PUNCH",
  13: "RANDOM_PUNCH",
  14: "ELBOW_CRAWLING",
  15: "LEFT_HOOK",
  16: "RIGHT_HOOK",
  17: "FORWARD_JUMP",
  18: "STEALTH_WALK",
  19: "INJURED_WALK",
  20: "LEDGE_WALKING",
  21: "OBJECT_CARRYING",
  22: "STEALTH_WALK_2",
  23: "HAPPY_DANCE_WALK",
  24: "ZOMBIE_WALK",
  25: "GUN_WALK",
  26: "SCARE_WALK",
};

/** 标准 Xbox 手柄按键索引（完全对齐 3pkg XBOX_VLA_MANUAL.md：LB 死人开关方案） */
export const PAD = {
  a: 0, // LB+A: HOLD 态抬至搬运姿 / 空手 TELEOP 触发挥手；LB+RB+A: 张手收臂复位
  b: 1, // B: 原位冻结 VLA 进入 HOLD 持物态 / 软停步 (无需 LB)
  x: 2, // LB+X: 组内切下一模式 (SLOW_WALK ↔ WALK) / 拳击滑步
  y: 3, // LB+Y: 组内切上一模式 / 随机组合拳
  deadman: 4, // LB: 走路死人开关 / 组合键前缀（与 3pkg 原包完全一致）
  lb: 4, // LB 别名
  rb: 5, // LB+RB: 微步精细档 (<=0.30m/s) / 双肩组合键前缀 (LB+RB+A / LB+RB+Start)
  lt: 6, // LB+LT: 减速 / 深蹲蹲低 / 左勾拳 (value > 0.5)
  rt: 7, // LB+RT: 加速 / 深蹲抬高 / 右勾拳 (value > 0.5)
  estop: 8, // Select/View (⧉): 硬件硬急停锁存 (无需 LB)
  start: 9, // Start/Menu (≡): 启动/确认进入 RL (无需 LB)；LB+RB+Start: 仿真三方联动归位
  r3: 11, // LB+R3: 朝向角重置归零 (yaw = 0)
  dpadUp: 12, // LB+↑: 站走组；不按 LB: 右肘上抬
  dpadDown: 13, // LB+↓: 深蹲组；不按 LB: 右肘下放
  dpadLeft: 14, // LB+←: 一键触发 VLA 抓取 Model 1（safe 档）/ 拳击组（full 档）
  dpadRight: 15, // LB+→: 一键触发 VLA 放置 Model 2（safe 档）/ 风格走（full 档）
} as const;

export const AXES = { vy: 0, vx: 1, wz: 2 } as const;

export const KEYS = {
  deadman: "shift",
  fwd: "w",
  back: "s",
  left: "a",
  right: "d",
  turnL: "q",
  turnR: "e",
  resetFacing: "r",
  microStep: "control",
  motionWave: " ",
  softPause: "backspace",
  rampConfirm: "enter",
  estop: "escape",
  speedOrHeightUp: "=",
  speedOrHeightDown: "-",
  modeNext: "]",
  modePrev: "[",
  group0: "1",
  group1: "2",
  group2: "3",
  group3: "4",
  vlaMod: "alt",
  armUp: "arrowup",
  armDown: "arrowdown",
  armLeft: "arrowleft",
  armRight: "arrowright",
  fsmDamp: "z",
  fsmStand: "x",
  fsmWalk: "c",
} as const;

export const DEFAULT_DEADZONE = 0.15;
export const MVP_MAX_SPEED = 0.8;

export const MAPPING: [string, string][] = [
  ["LB 左肩键 / Shift（按住）", "死人开关与组合键前缀（与 3pkg 原包完全一致），松开立即停步"],
  ["LB + 左摇杆 / Shift + WASD", "全向移动（按机器人当前朝向前/后/左/右/斜向行走）"],
  ["LB + 右摇杆 ←→ / Shift + QE", "原地或行进连续转向（LB + R3 / Shift + R 朝向归零）"],
  ["LB + RB / Shift + Ctrl", "微步精细档（速度上限 ≤ 0.30 m/s，适合桌沿对位）"],
  ["LB + RT / LT（或 Shift + = / -）", "站走组加速/减速；深蹲组无级抬高/蹲低（0.30~0.80 m）"],
  ["LB + 十字键 ↑ / ↓（或 Shift + 1 / 2）", "切换动作组：↑站立行走组 / ↓原地深蹲组"],
  ["LB + X / Y（或 Shift + ] / [）", "组内切换子模式（SLOW_WALK ↔ WALK）"],
  ["LB + 十字键 ← / →（或 Alt + 1 / 2）", "免长按一键触发 VLA 抓取 (Model 1) / VLA 放置 (Model 2)"],
  ["B 键 / Backspace（无需按 LB）", "VLA 原位冻结持物进入 HOLD（不动臂、不松手、可立刻走路）/ 软停步"],
  ["LB + A / Shift + Space", "HOLD 持物态：限速平滑抬至搬运姿（不松手）；空手态：原地挥手"],
  ["LB + RB + A / Shift + Ctrl + Space", "双肩防误触：平滑张手 + 收臂复位回 TELEOP"],
  ["LB + RB + Start / Shift + Ctrl + Enter", "仿真专属：三方联动归位（复位机器人/巧克力盒/挂绳/朝向/状态机）"],
  ["Start (≡) / Enter（无需按 LB）", "启动 / 真机 wait_confirm 确认进入 RL"],
  ["Select (⧉) / Esc（无需按 LB）", "最高优先级物理硬急停（立即停止 VLA 与 SONIC，全机切阻尼锁存）"],
];
