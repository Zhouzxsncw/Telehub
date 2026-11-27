"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { SearchIcon } from "@/components/shell/icons";
import { RUNS, type RunStatus } from "@/lib/mock";

const FILTERS: { key: "all" | RunStatus; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "running", label: "运行中" },
  { key: "queued", label: "排队" },
  { key: "done", label: "已完成" },
  { key: "failed", label: "失败" },
];

const STATUS_LABEL: Record<RunStatus, string> = {
  running: "推理中",
  queued: "排队",
  done: "已完成",
  failed: "失败",
};

const COLS = "96px minmax(0,1.4fr) 84px minmax(0,1.2fr) 92px 134px 56px 16px";

export default function TaskTable() {
  const [filter, setFilter] = useState<"all" | RunStatus>("all");
  const [query, setQuery] = useState("");

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return RUNS.filter((r) => {
      const matchFilter = filter === "all" || r.status === filter;
      const matchQuery =
        !q ||
        r.name.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q);
      return matchFilter && matchQuery;
    });
  }, [filter, query]);

  return (
    <>
      <div className="toolbar">
        <label className="search">
          <SearchIcon />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索任务 / run id"
          />
        </label>
        <div className="filters">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              className={filter === f.key ? "active" : ""}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <Link
          className="btn primary"
          href="/m/tasks/new"
          style={{ marginLeft: "auto" }}
        >
          + 提交任务
        </Link>
      </div>

      <div className="table">
        <div className="tr head" style={{ gridTemplateColumns: COLS }}>
          <span>状态</span>
          <span>任务</span>
          <span>模式</span>
          <span>镜像来源</span>
          <span>设备</span>
          <span>进度 / 成功率</span>
          <span>耗时</span>
          <span />
        </div>

        {rows.map((r) => (
          <Link
            key={r.id}
            href={`/m/tasks/${r.id}`}
            className="tr clickable"
            style={{ gridTemplateColumns: COLS }}
          >
            <span>
              <span className={`pill ${r.status}`}>
                <span className="dot" />
                {STATUS_LABEL[r.status]}
              </span>
            </span>
            <span className="name">
              {r.name}
              <small className="mono">{r.id}</small>
            </span>
            <span className="dim">{r.mode}</span>
            <span className="dim mono" style={{ fontSize: 10.5 }}>
              {r.image}
            </span>
            <span className="dim mono" style={{ fontSize: 10.5 }}>
              {r.device}
            </span>
            <div>
              <div className={`progress ${r.status}`}>
                <i style={{ width: `${r.progress}%` }} />
              </div>
              <div className="progress-text mono">
                {r.status === "queued" || r.status === "failed"
                  ? r.note
                  : `${r.episodesDone}/${r.episodesTotal} · ${r.success ?? 0}%`}
              </div>
            </div>
            <span className="dim mono">{r.duration}</span>
            <span className="right">›</span>
          </Link>
        ))}

        {rows.length === 0 && (
          <div
            className="tr"
            style={{ gridTemplateColumns: "1fr", color: "var(--muted)" }}
          >
            没有匹配的任务
          </div>
        )}
      </div>
    </>
  );
}
