"use client";

import { useEffect, useRef, useState } from "react";
import type { ValidationLogLine } from "@/lib/api/artifacts";

function fmtTs(ts: number): string {
  if (!ts) return "--:--:--";
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString("zh-CN", { hour12: false });
}

export default function LogTerminal({
  title,
  status,
  logs,
  maxHeight = 320,
  onClear,
}: {
  title: string;
  status?: "idle" | "queued" | "downloading" | "validating" | "passed" | "failed" | "live";
  logs: ValidationLogLine[];
  maxHeight?: number;
  onClear?: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [filter, setFilter] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);

  const visibleLogs = filter.trim()
    ? logs.filter((item) => item.line.toLowerCase().includes(filter.trim().toLowerCase()))
    : logs;

  useEffect(() => {
    if (!autoScroll || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [visibleLogs.length, autoScroll]);

  const statusMeta = (() => {
    switch (status) {
      case "passed":
      case "live":
        return { label: status === "passed" ? "验签通过" : "实时日志流", color: "#34d399" };
      case "failed":
        return { label: "验签失败", color: "#f87171" };
      case "downloading":
        return { label: "拉取资产中…", color: "#60a5fa" };
      case "validating":
        return { label: "沙盒验证中…", color: "#fbbf24" };
      case "queued":
        return { label: "排队中…", color: "#94a3b8" };
      default:
        return { label: "空闲", color: "#94a3b8" };
    }
  })();

  const copyAll = () => {
    const text = visibleLogs.map((l) => `[${fmtTs(l.ts)}] [${l.stream}] ${l.line}`).join("\n");
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div
      style={{
        border: "1px solid #2d3e52",
        borderRadius: 10,
        overflow: "hidden",
        background: "#0d1724",
        color: "#e2e8f0",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "8px 12px",
          background: "#152334",
          borderBottom: "1px solid #24364a",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: statusMeta.color,
              display: "inline-block",
            }}
          />
          <strong style={{ fontSize: 12.5, color: "#f8fafc" }}>{title}</strong>
          <span
            className="mono"
            style={{
              fontSize: 11,
              padding: "2px 7px",
              borderRadius: 999,
              background: "rgba(255,255,255,0.08)",
              color: statusMeta.color,
            }}
          >
            {statusMeta.label}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤关键词…"
            style={{
              height: 24,
              width: 140,
              padding: "0 8px",
              fontSize: 11.5,
              borderRadius: 5,
              border: "1px solid #334a63",
              background: "#0b1420",
              color: "#e2e8f0",
            }}
          />
          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, color: "#cbd5e1" }}>
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
            />
            自动滚屏
          </label>
          <button
            type="button"
            onClick={copyAll}
            style={{
              height: 24,
              padding: "0 8px",
              fontSize: 11,
              borderRadius: 5,
              border: "1px solid #334a63",
              background: "#1e3248",
              color: "#e2e8f0",
              cursor: "pointer",
            }}
          >
            {copied ? "已复制" : "复制日志"}
          </button>
          {onClear && (
            <button
              type="button"
              onClick={onClear}
              style={{
                height: 24,
                padding: "0 8px",
                fontSize: 11,
                borderRadius: 5,
                border: "1px solid #334a63",
                background: "#1e3248",
                color: "#e2e8f0",
                cursor: "pointer",
              }}
            >
              清空
            </button>
          )}
        </div>
      </div>

      <div
        ref={scrollRef}
        className="mono"
        style={{
          maxHeight,
          minHeight: 140,
          overflowY: "auto",
          padding: "10px 12px",
          fontSize: 12,
          lineHeight: 1.55,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        }}
      >
        {visibleLogs.length === 0 ? (
          <span style={{ color: "#64748b" }}>等待容器日志输出…</span>
        ) : (
          visibleLogs.map((item, idx) => (
            <div
              key={`${item.ts}-${idx}`}
              style={{
                color: item.stream === "stderr" ? "#fca5a5" : "#dbeafe",
              }}
            >
              <span style={{ color: "#64748b", marginRight: 8 }}>[{fmtTs(item.ts)}]</span>
              <span>{item.line}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
