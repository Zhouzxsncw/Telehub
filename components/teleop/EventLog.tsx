"use client";

import { useSimSnapshot } from "@/lib/sim/useSim";

type Row = { time: string; tag: string; text: string };

export default function EventLog({
  mode = "real",
  active = true,
  device,
}: {
  mode?: "sim" | "real";
  active?: boolean;
  device?: string;
}) {
  const snap = useSimSnapshot();

  let rows: Row[];
  if (!active) {
    rows =
      mode === "sim"
        ? [
            { time: "·", tag: "sys", text: "仿真会话未启动" },
            { time: "·", tag: "sys", text: "在左侧选择资产，点击「启动仿真会话」" },
            { time: "·", tag: "sys", text: "启动后这里显示运行时状态" },
          ]
        : [
            { time: "·", tag: "sys", text: "真机会话未就绪" },
            { time: "·", tag: "sys", text: "选择 B 端算力、机器人、运行时镜像并确认计费" },
            { time: "·", tag: "sys", text: "就绪后显示相机与租赁确认" },
          ];
  } else if (mode === "sim") {
    const s = snap.stats;
    rows = [
      { time: "·", tag: "sys", text: `资产 ${snap.assetName || "加载中"}` },
      {
        time: "·",
        tag: "sys",
        text: snap.ready
          ? `MuJoCo 就绪 · ${s?.nq ?? 0} qpos / ${s?.nu ?? 0} ctrl`
          : "MuJoCo WASM 加载中…",
      },
      {
        time: "·",
        tag: "state",
        text: snap.ready ? `物理步进 ${snap.fps} Hz · 仿真时间 ${snap.simTime.toFixed(1)}s` : "等待模型",
      },
      {
        time: "·",
        tag: snap.armed ? "cmd" : "warn",
        text: snap.armed ? "已使能 · 目标关节下发中" : "待使能：按住 LB，或使用 WASD / 方向键",
      },
      { time: "·", tag: "sys", text: "双路画面：three.js local_render（head / scene）" },
      { time: "·", tag: "sys", text: "示例为关节直控；契约指令 base/arm 待适配器" },
    ];
  } else {
    rows = [
      { time: "·", tag: "sys", text: `租赁确认 · ${device ?? "真机"} · 计费开始` },
      { time: "·", tag: "sys", text: "控制令牌签发 · 剩余 4m52s" },
      { time: "·", tag: "sys", text: "媒体面协商 webrtc（B 端）" },
      { time: "·", tag: "warn", text: "媒体面未就绪，暂不可下发指令" },
      { time: "·", tag: "sys", text: "硬件急停回路：正常（只读）" },
    ];
  }

  return (
    <section className="panel" style={{ minHeight: 0 }}>
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        <span>事件流</span>
        <span className="sp">
          <span style={{ fontSize: 9.5, color: "#a9b4ad" }}>
            {mode === "sim" ? "仿真运行时" : "全部模块共用"}
          </span>
        </span>
      </div>
      <div className="log">
        {rows.map((e, i) => (
          <div className="log-row" key={`${e.tag}-${i}`}>
            <time>{e.time}</time>
            <span className={`tag ${e.tag}`}>{e.tag.toUpperCase()}</span>
            <p>{e.text}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
