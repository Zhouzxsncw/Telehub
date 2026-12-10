import ModeModule from "@/components/platform/ModeModule";

export default function CollectPage() {
  return (
    <ModeModule
      title="数采"
      sim={{
        cards: [
          { title: "采集会话" },
          { title: "场景与初始态" },
          { title: "数据格式" },
          { title: "质检与标注" },
        ],
      }}
      real={{
        cards: [
          { title: "租约与排队" },
          { title: "遥操录制" },
          { title: "安全联锁" },
          { title: "时间同步" },
        ],
      }}
    />
  );
}