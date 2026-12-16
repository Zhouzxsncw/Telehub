"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  logsApi,
  type TraceEntry,
  type TraceFileItem,
  type TraceSource,
} from "@/lib/api/logs";

const SOURCE_META: Record<TraceSource, { label: string; desc: string; color: string; bg: string }> = {
  a_trace: {
    label: "A 端发出",
    desc: "Platform A 发往 B 的指令与 B 回传事件",
    color: "#1d4ed8",
    bg: "#eff6ff",
  },
  b_real: {
    label: "B 端真机",
    desc: "B 端接收指令、子进程调用、stdin 转发与输出",
    color: "#7c3aed",
    bg: "#f5f3ff",
  },
  b_sim: {
    label: "B 端仿真",
    desc: "B 端云仿真接收指令、调用与输出",
    color: "#0f766e",
    bg: "#f0fdfa",
  },
  b_flight: {
    label: "B→C 飞行日志",
    desc: "dev_live_runner planner 调用、B→C RPC 与 50Hz LowCmd 诊断",
    color: "#15803d",
    bg: "#f0fdf4",
  },
};

const STAGE_OPTIONS = [
  { value: "", label: "全部阶段" },
  { value: "a_tx", label: "A→B 发送 (a_tx)" },
  { value: "a_rx_event", label: "B→A 事件 (a_rx_event)" },
  { value: "b_rx_cmd", label: "B 接收指令 (b_rx_cmd)" },
  { value: "b_spawn", label: "B 启动子进程 (b_spawn)" },
  { value: "b_stdin_tx", label: "B→Runner 转发 (b_stdin_tx)" },
  { value: "b_runner_rx_cmd", label: "Runner 调用 Planner (b_runner_rx_cmd)" },
  { value: "b_to_c_rpc", label: "B→C 控制 RPC (b_to_c_rpc)" },
  { value: "b_to_c_lowcmd", label: "B→C 底层 LowCmd (b_to_c_lowcmd)" },
  { value: "safety_trip", label: "安全急停 (safety_trip)" },
  { value: "client_output", label: "子进程 stdout (client_output)" },
];

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtShortTs(ts?: string): string {
  if (!ts) return "—";
  const tIdx = ts.indexOf("T");
  if (tIdx < 0) return ts;
  return ts.slice(tIdx + 1).replace(/\+\d\d:\d\d$/, "");
}

function stageBadgeStyle(stage: string): { color: string; bg: string; border: string } {
  if (stage === "safety_trip" || stage.includes("error")) {
    return { color: "#b91c1c", bg: "#fef2f2", border: "#fecaca" };
  }
  if (stage.startsWith("a_")) {
    return { color: "#1d4ed8", bg: "#eff6ff", border: "#bfdbfe" };
  }
  if (stage === "b_to_c_lowcmd" || stage === "b_to_c_rpc") {
    return { color: "#15803d", bg: "#f0fdf4", border: "#bbf7d0" };
  }
  if (stage.startsWith("b_")) {
    return { color: "#7c3aed", bg: "#f5f3ff", border: "#ddd6fe" };
  }
  return { color: "#475569", bg: "#f8fafc", border: "#e2e8f0" };
}

function summarizeEntry(e: TraceEntry): string {
  const stage = String(e.stage || e.event || "");
  if (stage === "a_tx" || stage === "b_rx_cmd") {
    const cmdType = String(e.cmd_type || "");
    if (cmdType === "teleop") {
      const sup = Number(e.suppressed_since_last || 0);
      return `teleop mode=${e.mode} speed=${e.speed} h=${e.height} mv=${JSON.stringify(e.movement)} fc=${JSON.stringify(e.facing)}${e.route ? ` -> ${e.route}` : ""}${sup > 0 ? ` (+${sup}同帧)` : ""}`;
    }
    return `${cmdType} ${JSON.stringify(e.payload ?? e)}`;
  }
  if (stage === "b_spawn") {
    return `spawn ${e.runner} pid=${e.pid} cmd=${Array.isArray(e.cmd) ? e.cmd.join(" ") : ""}`;
  }
  if (stage === "b_stdin_tx") {
    const sup = Number(e.suppressed_since_last || 0);
    return `${e.kind === "key" ? `key=${e.key}` : JSON.stringify(e.payload)}${sup > 0 ? ` (+${sup}同帧)` : ""}`;
  }
  if (stage === "b_runner_rx_cmd") {
    if (e.planner_call) {
      return `teleop -> planner_ctrl.set_command(${JSON.stringify(e.planner_call)}) applied=${e.applied_to_planner} state=${e.state}`;
    }
    return `${e.cmd_type} ${JSON.stringify(e.call ?? e.payload ?? {})}`;
  }
  if (stage === "b_to_c_rpc") {
    const rest = { ...e };
    delete rest.ts; delete rest.ts_ms; delete rest.mono_ms; delete rest.side; delete rest.stage; delete rest._line;
    return `RPC ${JSON.stringify(rest)}`;
  }
  if (stage === "b_to_c_lowcmd") {
    return (
      `step=${e.step} [${e.state}] seq=${e.ctrl_seq ?? "-"} ` +
      `gz=${e.gz} |w|=${e.omega_norm} w=${JSON.stringify(e.omega)} ` +
      `dq=${e.max_dq}(j[${e.worst_dq_idx}]) raw=${e.raw_act_max}(il[${e.worst_raw_idx}]) ` +
      `q_d=${e.q_delta_max}(j[${e.worst_q_delta_idx}]) ` +
      `inf=${e.infer_ms}ms snd=${e.send_ms}ms dt=${e.loop_dt_ms}ms age=${e.state_age_ms}/${e.imu_age_ms}ms ` +
      `ub=${e.upper_mode} hand=${e.hand_dds_sent ? "tx" : "-"} cmd=${e.last_cmd}`
    );
  }
  if (stage === "safety_trip") {
    return `SAFETY TRIP: ${String(e.detail || "")} | last_cmd=${String(e.last_cmd || "")} | ring_flushed=${String(e.ring_flushed ?? 0)}`;
  }
  if (stage === "client_output") {
    return String(e.message || "");
  }
  if (stage === "a_rx_event" || stage === "executor_event") {
    return `event=${String(e.name || e.event || "")} ${JSON.stringify(e.data ?? {})}`;
  }
  const rest = { ...e };
  delete rest.ts; delete rest.ts_ms; delete rest.mono_ms; delete rest.side; delete rest._line;
  return JSON.stringify(rest);
}

export default function ControlLogsPage() {
  const [sourceTab, setSourceTab] = useState<TraceSource | "all">("all");
  const [files, setFiles] = useState<TraceFileItem[]>([]);
  const [bOnline, setBOnline] = useState<boolean>(true);
  const [bError, setBError] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState<boolean>(true);

  const [selected, setSelected] = useState<TraceFileItem | null>(null);
  const [entries, setEntries] = useState<TraceEntry[]>([]);
  const [totalLines, setTotalLines] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [loadingLog, setLoadingLog] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);

  const [stageFilter, setStageFilter] = useState<string>("");
  const [query, setQuery] = useState<string>("");
  const [limit, setLimit] = useState<number>(800);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(false);
  const [expandedLine, setExpandedLine] = useState<number | null>(null);

  const refreshList = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await logsApi.list(100);
      const merged = [...res.a_files, ...res.b_files].sort((a, b) => b.mtime_epoch - a.mtime_epoch);
      setFiles(merged);
      setBOnline(res.b_online);
      setBError(res.b_error ?? null);
      setSelected((prev) => prev ?? merged[0] ?? null);
    } catch (err) {
      setBError(err instanceof Error ? err.message : "加载日志列表失败");
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadLog = useCallback(async (file: TraceFileItem | null) => {
    if (!file) {
      setEntries([]);
      setTotalLines(0);
      setTruncated(false);
      return;
    }
    setLoadingLog(true);
    setLogError(null);
    try {
      const res = await logsApi.read(file.source, file.filename, {
        limit,
        stage: stageFilter || undefined,
        q: query.trim() || undefined,
      });
      setEntries(res.entries);
      setTotalLines(res.total_lines);
      setTruncated(res.truncated);
    } catch (err) {
      setLogError(err instanceof Error ? err.message : "读取日志失败");
      setEntries([]);
    } finally {
      setLoadingLog(false);
    }
  }, [limit, stageFilter, query]);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  useEffect(() => {
    void loadLog(selected);
  }, [selected, loadLog]);

  useEffect(() => {
    if (!autoRefresh || !selected) return;
    const t = setInterval(() => {
      void loadLog(selected);
    }, 2000);
    return () => clearInterval(t);
  }, [autoRefresh, selected, loadLog]);

  const filteredFiles = useMemo(() => {
    if (sourceTab === "all") return files;
    return files.filter((f) => f.source === sourceTab);
  }, [files, sourceTab]);

  return (
    <div style={{ maxWidth: 1520, margin: "0 auto", padding: "18px 20px 32px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>全链路控制日志（A → B → C）</h1>
          <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
            毫秒级 CST 时间戳追踪：A 端发出指令 · B 端接收与子进程调度 · dev_live_runner planner 调用与 B→C 底层 LowCmd / 黑匣子急停回溯
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span
            style={{
              fontSize: 12,
              padding: "3px 10px",
              borderRadius: 999,
              border: "1px solid var(--line)",
              background: bOnline ? "#f0fdf4" : "#fef2f2",
              color: bOnline ? "#15803d" : "#b91c1c",
            }}
          >
            {bOnline ? "B 端日志通道在线" : `B 端离线${bError ? `：${bError}` : ""}`}
          </span>
          <button type="button" className="btn" onClick={() => { void refreshList(); if (selected) void loadLog(selected); }}>
            刷新列表
          </button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "330px 1fr", gap: 14, alignItems: "start" }}>
        {/* 左侧：会话日志文件列表 */}
        <div className="card" style={{ padding: 12 }}>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 10 }}>
            {(["all", "a_trace", "b_real", "b_flight", "b_sim"] as const).map((k) => {
              const active = sourceTab === k;
              const label = k === "all" ? `全部 (${files.length})` : `${SOURCE_META[k].label} (${files.filter((f) => f.source === k).length})`;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSourceTab(k)}
                  style={{
                    fontSize: 11.5,
                    padding: "4px 8px",
                    borderRadius: 6,
                    border: "1px solid " + (active ? "#0f766e" : "var(--line)"),
                    background: active ? "#0f766e" : "#fff",
                    color: active ? "#fff" : "var(--text-2)",
                    cursor: "pointer",
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div style={{ maxHeight: "calc(100vh - 230px)", overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
            {loadingList && files.length === 0 && (
              <div style={{ padding: 16, fontSize: 12.5, color: "var(--muted)", textAlign: "center" }}>加载中…</div>
            )}
            {!loadingList && filteredFiles.length === 0 && (
              <div style={{ padding: 16, fontSize: 12.5, color: "var(--muted)", textAlign: "center" }}>
                暂无该来源日志文件（发起一次仿真或真机会话后将自动生成）
              </div>
            )}
            {filteredFiles.map((f) => {
              const meta = SOURCE_META[f.source];
              const isSel = selected?.source === f.source && selected?.filename === f.filename;
              return (
                <button
                  key={`${f.source}:${f.filename}`}
                  type="button"
                  onClick={() => { setSelected(f); setExpandedLine(null); }}
                  style={{
                    textAlign: "left",
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: "1px solid " + (isSel ? meta.color : "var(--line)"),
                    background: isSel ? meta.bg : "#fff",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: 3,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: meta.color }}>{meta.label}</span>
                    <span style={{ fontSize: 11, color: "var(--muted)" }}>{fmtSize(f.size_bytes)}</span>
                  </div>
                  <div style={{ fontSize: 12, fontFamily: "monospace", color: "var(--text-1)", wordBreak: "break-all" }}>
                    {f.filename}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>{f.mtime}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 右侧：日志内容与筛选 */}
        <div className="card" style={{ padding: 12, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              style={{ fontSize: 12, padding: "5px 8px", borderRadius: 6, border: "1px solid var(--line)", background: "#fff" }}
            >
              {STAGE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            <input
              type="text"
              placeholder="搜索关键词（如 teleop / omega / SAFETY / ctrl_seq）"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ flex: "1 1 220px", fontSize: 12, padding: "5px 10px", borderRadius: 6, border: "1px solid var(--line)" }}
            />
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              style={{ fontSize: 12, padding: "5px 8px", borderRadius: 6, border: "1px solid var(--line)", background: "#fff" }}
            >
              <option value={200}>最近 200 条</option>
              <option value={800}>最近 800 条</option>
              <option value={2000}>最近 2000 条</option>
              <option value={5000}>最近 5000 条</option>
            </select>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, color: "var(--text-2)", cursor: "pointer" }}>
              <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
              2s 自动刷新
            </label>
            {selected && (
              <a
                className="btn"
                href={logsApi.downloadUrl(selected.source, selected.filename)}
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: 12, padding: "4px 10px" }}
              >
                下载 JSONL
              </a>
            )}
          </div>

          {selected && (
            <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <span>
                当前文件：<code>{selected.filename}</code>（{SOURCE_META[selected.source].desc}）
              </span>
              <span>
                共 {totalLines} 行 · 显示 {entries.length} 条{truncated ? "（已截断为最新）" : ""}
              </span>
            </div>
          )}

          {logError && (
            <div style={{ padding: 12, borderRadius: 8, background: "#fef2f2", color: "#b91c1c", fontSize: 12.5, marginBottom: 8 }}>
              {logError}
            </div>
          )}

          <div
            style={{
              maxHeight: "calc(100vh - 280px)",
              overflowY: "auto",
              border: "1px solid var(--line)",
              borderRadius: 8,
              background: "#fcfcfd",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
              fontSize: 11.5,
            }}
          >
            {loadingLog && entries.length === 0 && (
              <div style={{ padding: 20, textAlign: "center", color: "var(--muted)" }}>读取日志中…</div>
            )}
            {!loadingLog && entries.length === 0 && !logError && (
              <div style={{ padding: 20, textAlign: "center", color: "var(--muted)" }}>无匹配日志条目</div>
            )}
            {entries.map((e, idx) => {
              const stage = String(e.stage || e.event || "log");
              const st = stageBadgeStyle(stage);
              const lineNo = e._line ?? idx + 1;
              const isOpen = expandedLine === lineNo;
              const isTrip = stage === "safety_trip" || (typeof e.omega_norm === "number" && e.omega_norm > 3.0);
              return (
                <div
                  key={`${lineNo}-${idx}`}
                  onClick={() => setExpandedLine(isOpen ? null : lineNo)}
                  style={{
                    padding: "5px 10px",
                    borderBottom: "1px solid #f1f5f9",
                    background: isTrip ? "#fef2f2" : idx % 2 === 0 ? "#fff" : "#f8fafc",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ display: "grid", gridTemplateColumns: "46px 104px 140px 1fr", gap: 8, alignItems: "baseline" }}>
                    <span style={{ color: "#94a3b8" }}>#{lineNo}</span>
                    <span style={{ color: "#334155", fontWeight: 500 }}>{fmtShortTs(e.ts)}</span>
                    <span
                      style={{
                        display: "inline-block",
                        padding: "1px 6px",
                        borderRadius: 4,
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: st.color,
                        background: st.bg,
                        border: `1px solid ${st.border}`,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {e.side ? `${e.side}:${stage}` : stage}
                    </span>
                    <span style={{ color: "#0f172a", wordBreak: "break-word", whiteSpace: "pre-wrap" }}>
                      {summarizeEntry(e)}
                    </span>
                  </div>
                  {isOpen && (
                    <pre
                      style={{
                        margin: "6px 0 2px 46px",
                        padding: 8,
                        borderRadius: 6,
                        background: "#0f172a",
                        color: "#e2e8f0",
                        fontSize: 11,
                        overflowX: "auto",
                      }}
                    >
                      {JSON.stringify(e, null, 2)}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
