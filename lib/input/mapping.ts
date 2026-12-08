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

/** 标准 Xbox 手柄按键索引（RT 死人开关方案） */
export const PAD = {
  a: 0, // RT+A: 原地站稳触发挥手 (kit_wave_gentle)
  b: 1, // B: 软暂停 / 中断挥手 / 深蹲回站 (无需 RT)
  x: 2, // RT+X: 组内切换上一个模式 / 拳击滑步
  y: 3, // RT+Y: 组内切换下一个模式 / 随机组合拳
  lb: 4, // RT+LB: 加速 / 深蹲抬高 / 右勾拳
  rb: 5, // RT+RB: 微步精细档 (<=0.30m/s) / 右直拳
  lt: 6, // RT+LT: 减速 / 深蹲蹲低 / 左勾拳 (value > 0.5)
  deadman: 7, // RT: 死人开关 (value > 0.5，松开立即回 IDLE)
  estop: 8, // Select/View (⧉): 硬急停锁存 (无需 RT)
  start: 9, // Start/Menu (≡): 真机 wait_confirm 确认进入 RL (无需 RT)
  r3: 11, // RT+R3: 朝向角归零 (resetFacing)
  dpadUp: 12, // RT+↑: 组0(站/走/跑)；不按RT: 右肘上抬
  dpadDown: 13, // RT+↓: 组1(深蹲/跪爬)；不按RT: 右肘下放
  dpadLeft: 14, // RT+←: 组2(拳击,full)；不按RT: 右肘左移
  dpadRight: 15, // RT+→: 组3(风格走,full)；不按RT: 右肘右移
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
  modePrev: "[",
  modeNext: "]",
  group0: "1",
  group1: "2",
  group2: "3",
  group3: "4",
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
  ["RT 右扳机 / Shift（按住）", "死人开关（deadman），松开立即回 IDLE 稳站"],
  ["RT + 左摇杆 / Shift + WASD", "全向移动（前后左右斜向）"],
  ["RT + 右摇杆 ←→ / Shift + QE", "原地或行进转向（RT + R3 / R 朝向归零）"],
  ["RT + RB / Shift + Ctrl", "微步精细档（速度上限 ≤ 0.30 m/s）；拳击组为右直拳"],
  ["RT + LB / LT（或 = / -）", "行走组加速/减速；深蹲组无级抬高/蹲低；拳击组右/左勾拳"],
  ["RT + A / Shift + Space", "原地站稳触发平稳挥手（kit_wave_gentle）"],
  ["RT + 十字键 ↑↓←→（或 1~4）", "切换动作组：↑站走 / ↓深蹲跪爬 / ←拳击(full) / →风格走(full)"],
  ["RT + X / Y（或 [ / ]）", "当前动作组内切换子模式（如 SLOW_WALK ↔ WALK ↔ RUN）"],
  ["十字键 ↑↓←→ / 方向键（不按 RT）", "本地练手 / 云仿真：右手肘上下与左右微调（arm_teleop）"],
  ["B 键 / Backspace（无需 RT）", "软暂停：立即停步 / 中断挥手 / 深蹲回站 IDLE"],
  ["Start 键 / Enter（无需 RT）", "真机 wait_confirm 阶段确认进入 RL（ramp_confirm）"],
  ["Select (⧉) / Esc（无需 RT）", "物理急停（estop：最高优先级，切阻尼并锁存）"],
];
