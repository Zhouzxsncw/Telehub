export const ERROR_CODES = [
  "TOKEN_EXPIRED", "FORBIDDEN", "LEASE_CONFLICT", "STATION_OFFLINE", "ROBOT_OFFLINE",
  "BRIDGE_DOWN", "FSM_TRANSITION_DENIED", "SAFETY_BLOCKED", "ESTOP_LATCHED",
  "NOT_CONTROL_HOLDER", "CONTRACT_VERSION_MISMATCH", "MEDIA_UNAVAILABLE", "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export const ERROR_TEXT: Record<ErrorCode, string> = {
  TOKEN_EXPIRED: "控制令牌已过期", FORBIDDEN: "没有执行此操作的权限", LEASE_CONFLICT: "工位已被占用",
  STATION_OFFLINE: "工位当前离线", ROBOT_OFFLINE: "机器人当前离线", BRIDGE_DOWN: "机器人链路中断",
  FSM_TRANSITION_DENIED: "当前状态不允许此切换", SAFETY_BLOCKED: "安全策略拦截了本次操作",
  ESTOP_LATCHED: "急停已锁存", NOT_CONTROL_HOLDER: "当前用户没有控制权",
  CONTRACT_VERSION_MISMATCH: "前后端契约版本不兼容", MEDIA_UNAVAILABLE: "媒体流不可用", INTERNAL: "服务内部错误",
};
