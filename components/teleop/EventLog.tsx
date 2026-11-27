"use client";

import { useState } from "react";
import { useTeleop, type TeleopEventItem } from "@/lib/teleop/store";

function fmtTime(ms: number) {
  const d = new Date(ms);
  return `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, "0")}`;
}

export default function EventLog() {
  const store = useTeleop();
  const [source, setSource] = useState<"all" | TeleopEventItem["source"]>("all");
  const [level, setLevel] = useState<"all" | TeleopEventItem["level"]>("all");
  const [paused, setPaused] = useState(false);

  const filtered = store.events.filter((e) => {
    if (source !== "all" && e.source !== source) return false;
    if (level !== "all" && e.level !== level) return false;
    return true;
  });

  return (
    <section className="panel" style={{ minHeight: 0 }}>
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        事件日志
        <span className="sp log-filters">
          <select
            className="log-select"
            value={source}
            onChange={(e) => setSource(e.target.value as typeof source)}
            aria-label="来源筛选"
          >
            <option value="all">全部来源</option>
            <option value="browser">浏览器</option>
            <option value="A">A</option>
            <option value="B">B</option>
            <option value="C">C</option>
          </select>
          <select
            className="log-select"
            value={level}
            onChange={(e) => setLevel(e.target.value as typeof level)}
            aria-label="级别筛选"
          >
            <option value="all">全部级别</option>
            <option value="info">info</option>
            <option value="warn">warn</option>
            <option value="error">error</option>
          </select>
          <button
            type="button"
            className="btn ghost"
            style={{ height: 22, padding: "0 8px", fontSize: 10 }}
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? "继续" : "暂停"}
          </button>
        </span>
      </div>

      <div className="log">
        {filtered.length === 0 ? (
          <div className="log-row">
            <span className="t">·</span>
            <span className="tag sys">sys</span>
            <span className="msg">暂无匹配事件</span>
          </div>
        ) : (
          (paused ? filtered.slice(0, 40) : filtered.slice(0, 80)).map((ev) => (
            <div className="log-row" key={ev.id}>
              <span className="t">{fmtTime(ev.t)}</span>
              <span className={`tag ${ev.level === "error" ? "warn" : ev.level === "warn" ? "warn" : "sys"}`}>
                {ev.source}
              </span>
              <span className="msg">{ev.text}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
