import ModeModule from "@/components/platform/ModeModule";

export default function EvalPage() {
  return (
    <ModeModule
      title="评测"
      sim={{
        cards: [
          { title: "评测基准" },
          { title: "批量执行" },
          { title: "跨运行对比" },
          { title: "失败聚类" },
        ],
      }}
      real={{
        cards: [
          { title: "真机租约" },
          { title: "人工接管" },
          { title: "安全边界" },
          { title: "结果归档" },
        ],
      }}
    />
  );
}