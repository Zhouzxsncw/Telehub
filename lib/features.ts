// Feature flags. MVP (12/4) hides capabilities that are not in the
// 虚实闭环训练场 MVP scope; the code is kept so they can be re-enabled.
export const FEATURES = {
  /** 积分钱包、充值、费率与计费展示 */
  billing: false,
  /** 真机租赁时选择算力套餐（MVP 只有一台 4090，由 A 调度） */
  computePlanPicker: false,
  /** 真机遥操时选择运行时镜像（遥操执行器由平台提供，镜像只在提交策略时需要） */
  runtimeImagePicker: false,
  /** 云仿真（B headless MuJoCo 状态驱动渲染） */
  remoteSim: true,
  /** 数采 / 评测占位页 */
  dataPages: false,
} as const;
