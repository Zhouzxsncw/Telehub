import ModeModule from "@/components/platform/ModeModule";

export default function EvalPage() {
  return (
    <ModeModule
      title="评测"
      intro="批量 episode 的指标汇总、跨运行对比与失败分析"
      sim={{
        note: "仿真评测：策略在 B 端 GPU 推理，画面回传用于核验",
        cards: [
          { title: "评测基准", desc: "统一场景、episodes 与成功判定标准" },
          { title: "批量执行", desc: "按资产与初始态并行跑 episode，汇总指标" },
          { title: "跨运行对比", desc: "成功率、奖励与失败分布横向比较" },
          { title: "失败聚类", desc: "按失败原因归组，回放定位问题 episode" },
        ],
      }}
      real={{
        note: "真机评测：策略仍在 B 端，设备租约与人工接管兜底",
        cards: [
          { title: "真机租约", desc: "评测任务排队获取设备，窗口内独占" },
          { title: "人工接管", desc: "异常时遥操优先，策略暂停而不并行下发" },
          { title: "安全边界", desc: "软急停、速度限制与工作空间约束" },
          { title: "结果归档", desc: "真机 episode 视频与指标与仿真结果对齐" },
        ],
      }}
    />
  );
}
