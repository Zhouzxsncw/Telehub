"use client";

import { useState } from "react";
import { EPISODES, RUN_LOGS } from "@/lib/mock";

type Tab = "logs" | "eps" | "art";

export default function RunTabs({
  done,
  total,
}: {
  done: number;
  total: number;
}) {
  const [tab, setTab] = useState<Tab>("logs");

  return (
    <section className="panel" style={{ minHeight: 0 }}>
      <div className="tabs">
        <button
          className={tab === "logs" ? "active" : ""}
          onClick={() => setTab("logs")}
        >
          日志
        </button>
        <button
          className={tab === "eps" ? "active" : ""}
          onClick={() => setTab("eps")}
        >
          Episode ({done}/{total})
        </button>
        <button
          className={tab === "art" ? "active" : ""}
          onClick={() => setTab("art")}
        >
          产物
        </button>
        <span className="sp">SSE 实时 · 自动跟随</span>
      </div>

      {tab === "logs" && (
        <div className="log">
          {RUN_LOGS.map((l) => (
            <div className="log-row" key={l.time + l.text}>
              <time>{l.time}</time>
              <span className={`tag ${l.tag}`}>{l.tag.toUpperCase()}</span>
              <p>{l.text}</p>
            </div>
          ))}
        </div>
      )}

      {tab === "eps" && (
        <div className="ep-scroll">
          <div className="ep-row head">
            <span>#</span>
            <span>状态</span>
            <span>时长</span>
            <span>奖励</span>
            <span>失败原因</span>
            <span />
          </div>
          {EPISODES.map((e) => (
            <div className="ep-row" key={e.index}>
              <span className="mono">{e.index}</span>
              <span className={e.ok ? "ok" : "bad"}>{e.ok ? "成功" : "失败"}</span>
              <span className="mono">{e.duration}</span>
              <span className="mono">{e.reward}</span>
              <span className="dim">{e.reason}</span>
              <span className="lnk">回放</span>
            </div>
          ))}
        </div>
      )}

      {tab === "art" && (
        <div className="ep-scroll">
          <div className="ep-row">
            <span className="mono">metrics.json</span>
            <span className="dim">成功率 / 奖励 / 失败分布</span>
            <span />
            <span />
            <span />
            <span className="lnk">下载</span>
          </div>
          <div className="ep-row">
            <span className="mono">episodes/</span>
            <span className="dim">50 条轨迹 + 双路视频</span>
            <span />
            <span />
            <span />
            <span className="lnk">浏览</span>
          </div>
          <div className="ep-row">
            <span className="mono">model.onnx</span>
            <span className="dim">本次运行的权重快照</span>
            <span />
            <span />
            <span />
            <span className="lnk">下载</span>
          </div>
        </div>
      )}
    </section>
  );
}
