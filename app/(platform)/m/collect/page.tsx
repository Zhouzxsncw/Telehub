import ModeModule from "@/components/platform/ModeModule";

export default function CollectPage() {
  return (
    <ModeModule
      title="数采"
      intro="遥操与策略执行的会话录制、数据集版本与导出"
      sim={{
        note: "仿真数采：同一资产下批量生成 episode，零真机成本",
        cards: [
          { title: "采集会话", desc: "以 Run 为单位录制双路视频、指令流与状态流" },
          { title: "场景与初始态", desc: "选择仿真资产与初始状态，批量生成 episode" },
          { title: "数据格式", desc: "LeRobot / RLDS 导出，包含相机与本体状态" },
          { title: "质检与标注", desc: "失败样本回放、人工打分、按时间轴切片" },
        ],
      }}
      real={{
        note: "真机数采：设备租约 + 人工遥操，全程可回放",
        cards: [
          { title: "租约与排队", desc: "按设备申请时段，避免多人同时控制" },
          { title: "遥操录制", desc: "手柄指令、双臂关节与双路相机同步录制" },
          { title: "安全联锁", desc: "急停与失联自动零速，录制标记异常片段" },
          { title: "时间同步", desc: "指令、状态、视频统一时间基准，便于对齐" },
        ],
      }}
    />
  );
}
