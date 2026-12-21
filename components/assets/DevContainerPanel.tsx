"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { artifactsApi, type PlatformCatalog } from "@/lib/api/artifacts";
import {
  devContainersApi,
  type DevContainerItem,
  type DevContainerQuota,
} from "@/lib/api/devContainers";
import LargeFileUploader from "./LargeFileUploader";

function formatGb(mb: number): string {
  if (mb < 1024) return `${mb} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

export default function DevContainerPanel({ initialImage }: { initialImage?: string } = {}) {
  const [catalog, setCatalog] = useState<PlatformCatalog | null>(null);
  const [containers, setContainers] = useState<DevContainerItem[]>([]);
  const [quota, setQuota] = useState<DevContainerQuota | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Create form
  const [cName, setCName] = useState("");
  const [cRobot, setCRobot] = useState("g1_dex3");
  const [cImage, setCImage] = useState(initialImage || "mvp/g1-dev-base:1.0");
  const [cGpu, setCGpu] = useState(true);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [confirmDestroy, setConfirmDestroy] = useState<DevContainerItem | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [cat, res] = await Promise.all([
        artifactsApi.catalog(),
        devContainersApi.list(),
      ]);
      setCatalog(cat);
      setContainers(res.items);
      setQuota(res.quota);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "无法读取开发容器",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialImage) setCImage(initialImage);
  }, [initialImage]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const activeContainer =
    containers.find((c) => c.id === activeId && c.status === "RUNNING") ?? null;

  const atUserTotalLimit = quota ? quota.user_total >= quota.user_max_total : false;
  const atUserRunningLimit = quota ? quota.user_running >= quota.user_max_running : false;
  const atGlobalLimit = quota ? quota.global_running >= quota.global_max_running : false;
  const createDisabled = creating || atUserTotalLimit || atUserRunningLimit || atGlobalLimit;
  const createDisabledReason = atUserTotalLimit
    ? `已达总数上限 (${quota?.user_total}/${quota?.user_max_total})`
    : atUserRunningLimit
      ? `已有运行中容器 (${quota?.user_running}/${quota?.user_max_running})`
      : atGlobalLimit
        ? `全局并发已满 (${quota?.global_running}/${quota?.global_max_running})`
        : "";

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError("");
    setNotice("");
    try {
      const res = await devContainersApi.create({
        name: cName.trim() || `${cRobot} 开发容器`,
        robot_model: cRobot,
        base_image_id: cImage,
        gpu_enabled: Boolean(quota?.gpu_allowed && cGpu),
      });
      setContainers((prev) => [res.container, ...prev]);
      setQuota(res.quota);
      setCName("");
      setActiveId(res.container.id);
      setNotice(`容器 ${res.container.id} 已启动${res.container.gpu_enabled ? " · GPU" : ""}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "启动开发容器失败");
    } finally {
      setCreating(false);
    }
  };

  const handleResume = async (cid: string) => {
    setBusyId(cid);
    setError("");
    try {
      const res = await devContainersApi.resume(cid);
      setContainers((prev) => prev.map((c) => (c.id === cid ? res.container : c)));
      setQuota(res.quota);
      setActiveId(cid);
    } catch (err) {
      setError(err instanceof Error ? err.message : "唤醒开发容器失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleStop = async (cid: string) => {
    setBusyId(cid);
    setError("");
    try {
      const res = await devContainersApi.stop(cid);
      setContainers((prev) => prev.map((c) => (c.id === cid ? res.container : c)));
      setQuota(res.quota);
      if (activeId === cid) setActiveId(null);
      setNotice(`容器 ${cid} 已休眠 · /workspace 保留 7 天`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "休眠开发容器失败");
    } finally {
      setBusyId(null);
    }
  };

  const executeDestroy = async (target: DevContainerItem) => {
    setConfirmDestroy(null);
    setBusyId(target.id);
    setError("");
    try {
      const res = await devContainersApi.destroy(target.id);
      setContainers((prev) => prev.filter((c) => c.id !== target.id));
      setQuota(res.quota);
      if (activeId === target.id) setActiveId(null);
      setNotice(`容器 ${target.id} 已销毁 · 持久卷已删除`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "销毁开发容器失败");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Quota Summary Strip */}
      {quota && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 10,
            alignItems: "center",
            padding: "9px 14px",
            background: "var(--surface)",
            border: "1px solid var(--line)",
            borderRadius: 10,
            fontSize: 12,
          }}
        >
          <span>
            <b>运行</b>
            <span className="mono">
              {quota.user_running} / {quota.user_max_running}
            </span>
          </span>
          <span style={{ color: "var(--muted)" }}>·</span>
          <span>
            <b>容器</b>
            <span className="mono">
              {quota.user_total} / {quota.user_max_total}
            </span>
          </span>
          <span style={{ color: "var(--muted)" }}>·</span>
          <span>
            <b>全局</b>
            <span className="mono">
              {quota.global_running} / {quota.global_max_running}
            </span>
          </span>
          <span style={{ color: "var(--muted)" }}>·</span>
          <span>
            <b>单卷</b>
            <span className="mono">{formatGb(quota.disk_quota_mb)}</span>
          </span>
          <span
            className="chip"
            style={{ marginLeft: "auto", background: "var(--accent-soft)", color: "var(--accent-strong)" }}
          >
            {quota.gpu_allowed ? "GPU 开放" : "CPU-only"}
          </span>
        </div>
      )}

      {notice && (
        <div
          className="asset-busy"
          style={{ borderColor: "#86efac", background: "#ecfdf5", color: "#15803d" }}
        >
          {notice}
        </div>
      )}
      {error && <div className="asset-error">{error}</div>}

      {/* Destroy Confirmation Modal */}
      {confirmDestroy && (
        <div
          style={{
            border: "1.5px solid var(--danger)",
            background: "var(--danger-soft)",
            borderRadius: 12,
            padding: "14px 16px",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ fontWeight: 600, color: "var(--danger)", fontSize: 13.5 }}>
            销毁「{confirmDestroy.name}」({confirmDestroy.id})？
          </div>
          <div style={{ fontSize: 12, color: "var(--text-2)", lineHeight: 1.6 }}>
            将执行 <code>docker rm -f</code> 并永久清空持久卷{" "}
            <code>{confirmDestroy.volume_path || `/data/telehub/workspaces/${confirmDestroy.id}`}</code>
            （已占用 <b>{formatGb(confirmDestroy.disk_used_mb)}</b>），不可恢复。
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn danger"
              onClick={() => void executeDestroy(confirmDestroy)}
            >
              确认销毁
            </button>
            <button type="button" className="btn" onClick={() => setConfirmDestroy(null)}>
              取消
            </button>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-head" style={{ height: "auto", minHeight: 42, padding: "6px 12px", flexWrap: "wrap", gap: 6 }}>
          <span>新建开发容器</span>
          <div className="sp" style={{ display: "flex", gap: 6 }}>
            <a className="btn primary" style={{ height: 26, fontSize: 11.5 }}
              href={devContainersApi.aiAdapterPromptDownloadUrl()}
              download="云端开发容器_AI代码适配提示词.md">
              AI 适配提示词
            </a>
            <Link className="btn" style={{ height: 26, fontSize: 11.5 }} href="/m/guide?tab=cloud-dev">
              开发指南
            </Link>
          </div>
        </div>
        <form
          className="panel-body"
          onSubmit={(e) => void handleCreate(e)}
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: 12,
            alignItems: "end",
          }}
        >
          <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
            <span>容器名称</span>
            <input
              className="input"
              value={cName}
              onChange={(e) => setCName(e.target.value)}
              placeholder="例如 g1-vla-20gb-dev"
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
            <span>目标机型</span>
            <select className="input" value={cRobot} onChange={(e) => setCRobot(e.target.value)}>
              {(catalog?.robots ?? [{ id: "g1_dex3", name: "Unitree G1 + Dex3-1 (43 DoF)" }]).map(
                (r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ),
              )}
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
            <span>基础镜像</span>
            <select className="input" value={cImage} onChange={(e) => setCImage(e.target.value)}>
              {(
                catalog?.images.filter((img) => img.selectable !== false) ?? [
                  {
                    id: "mvp/g1-dev-base:1.0",
                    label: "G1 开发者基础镜像",
                  },
                ]
              ).map((img) => (
                <option key={img.id} value={img.id}>
                  {img.id}
                </option>
              ))}
            </select>
          </label>
          {quota?.gpu_allowed && (
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 12,
                height: 34,
                cursor: "pointer",
              }}
            >
              <input type="checkbox" checked={cGpu} onChange={(e) => setCGpu(e.target.checked)} />
              <span>挂载 GPU</span>
            </label>
          )}
          <div>
            <button
              type="submit"
              className="btn primary block"
              style={{ height: 34 }}
              disabled={createDisabled}
              title={createDisabledReason || undefined}
            >
              {creating ? "启动中…" : createDisabledReason || "启动"}
            </button>
          </div>
        </form>
      </div>

      {activeContainer && (
        <div className="panel">
          <div
            className="panel-head"
            style={{ height: "auto", minHeight: 44, padding: "6px 12px", flexWrap: "wrap" }}
          >
            <span className="mono" style={{ fontWeight: 600 }}>
              IDE · {activeContainer.name} ({activeContainer.id})
            </span>
            <span className="chip">{activeContainer.base_image_id}</span>
            <span className="chip mono">
              磁盘 {formatGb(activeContainer.disk_used_mb)} / {formatGb(activeContainer.disk_quota_mb)}
            </span>
            <div className="sp" style={{ flexWrap: "wrap" }}>
              <button
                type="button"
                className={`btn ${uploadOpen ? "" : "primary"}`}
                style={{ height: 28, fontSize: 11.5 }}
                onClick={() => setUploadOpen((v) => !v)}
              >
                {uploadOpen ? "收起上传" : "大文件上传"}
              </button>
              <a
                className="btn"
                style={{ height: 28, fontSize: 11.5 }}
                href={devContainersApi.ideIframeUrl(activeContainer.id)}
                target="_blank"
                rel="noreferrer"
              >
                新窗口打开
              </a>
              <button
                type="button"
                className="btn"
                style={{ height: 28, fontSize: 11.5 }}
                onClick={() => setActiveId(null)}
              >
                收起 IDE
              </button>
            </div>
          </div>

          {uploadOpen && (
            <LargeFileUploader
              containerId={activeContainer.id}
              onUploaded={() => void refresh()}
            />
          )}

          <div style={{ height: 520, background: "#1e1e1e" }}>
            <iframe
              key={activeContainer.id}
              title={`Dev Container IDE ${activeContainer.id}`}
              src={devContainersApi.ideIframeUrl(activeContainer.id)}
              allow="clipboard-read; clipboard-write"
              style={{ width: "100%", height: "100%", border: 0, display: "block" }}
            />
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-head">
          <span>我的开发容器 ({containers.length})</span>
          <div className="sp">
            <button type="button" className="btn" style={{ height: 26, fontSize: 11.5 }} onClick={() => void refresh()}>
              刷新
            </button>
          </div>
        </div>
        <div className="panel-body">
          {loading ? (
            <p className="prepare-note">加载中…</p>
          ) : containers.length === 0 ? (
            <p className="prepare-note">暂无开发容器</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {containers.map((c) => {
                const isRunning = c.status === "RUNNING";
                const isBusy = busyId === c.id;
                const pct = Math.min(100, Math.round((c.disk_used_mb / Math.max(1, c.disk_quota_mb)) * 100));
                const isDiskFull = c.disk_used_mb >= c.disk_quota_mb;
                const isDiskWarn = !isDiskFull && c.disk_used_mb >= c.disk_warn_mb;
                const barColor = isDiskFull
                  ? "var(--danger)"
                  : isDiskWarn
                    ? "var(--warn)"
                    : "var(--accent)";

                return (
                  <div
                    key={c.id}
                    style={{
                      border: "1px solid var(--line)",
                      borderRadius: 10,
                      padding: 12,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 260, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong>{c.name}</strong>
                        <span className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
                          {c.id}
                        </span>
                        <span className={`pill ${isRunning ? "ok" : c.status === "ERROR" ? "danger" : "warn"}`}>
                          <span className="dot" />
                          {c.status}
                        </span>
                        <span className="chip">{c.robot_model}</span>
                        <span className="chip">{c.gpu_enabled ? "GPU" : "CPU-only"}</span>
                      </div>
                      <div className="mono" style={{ fontSize: 11.5, color: "var(--muted)" }}>
                        镜像: {c.base_image_id}
                      </div>
                      {/* 100 GB Disk Usage Bar */}
                      <div style={{ display: "flex", alignItems: "center", gap: 8, maxWidth: 360 }}>
                        <div
                          style={{
                            flex: 1,
                            height: 6,
                            borderRadius: 999,
                            background: "var(--surface-3)",
                            overflow: "hidden",
                          }}
                        >
                          <div
                            style={{
                              width: `${pct}%`,
                              height: "100%",
                              background: barColor,
                              transition: "width 0.2s ease",
                            }}
                          />
                        </div>
                        <span
                          className="mono"
                          style={{
                            fontSize: 11,
                            color: isDiskFull ? "var(--danger)" : isDiskWarn ? "var(--warn)" : "var(--muted)",
                            fontWeight: isDiskFull || isDiskWarn ? 600 : 400,
                          }}
                        >
                          {formatGb(c.disk_used_mb)} / {formatGb(c.disk_quota_mb)}
                          {isDiskFull ? "（已满）" : isDiskWarn ? "（>90% 告警）" : ""}
                        </span>
                      </div>
                      {c.latest_revision && (
                        <div
                          style={{
                            marginTop: 4,
                            padding: "6px 10px",
                            borderRadius: 8,
                            background: "var(--surface-2)",
                            border: "1px solid var(--line)",
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            flexWrap: "wrap",
                            fontSize: 11.5,
                          }}
                        >
                          <span className="mono" style={{ fontWeight: 600 }}>
                            {c.latest_revision.id}
                          </span>
                          <span
                            className={`pill ${c.latest_revision.check_passed ? "ok" : "warn"}`}
                            style={{ fontSize: 10.5 }}
                          >
                            <span className="dot" />
                            {c.latest_revision.check_passed ? "① check 通过" : "① 待 check"}
                          </span>
                          <span
                            className={`pill ${c.latest_revision.sim_verified ? "ok" : "warn"}`}
                            style={{ fontSize: 10.5 }}
                          >
                            <span className="dot" />
                            {c.latest_revision.sim_verified ? "② sim 通过" : "② 待云仿真"}
                          </span>
                          <span
                            className="mono"
                            style={{ color: "var(--muted)" }}
                            title={`code ${c.latest_revision.code_sha256} · model ${c.latest_revision.model_version} · scene ${c.latest_revision.scene_version}`}
                          >
                            指纹 {c.latest_revision.code_sha256.slice(0, 8)}
                          </span>
                          {c.latest_revision.sim_verified ? (
                            <Link
                              className="btn primary"
                              style={{ height: 24, fontSize: 11, marginLeft: "auto" }}
                              href={`/m/workspace?route=real&dev_rev=${encodeURIComponent(c.latest_revision.id)}`}
                            >
                              真机选工位
                            </Link>
                          ) : c.latest_revision.check_passed && c.latest_revision.sim_session_id ? (
                            <Link
                              className="btn"
                              style={{ height: 24, fontSize: 11, marginLeft: "auto" }}
                              href={`/m/workspace?route=sim&dev_rev=${encodeURIComponent(c.latest_revision.id)}&session=${encodeURIComponent(c.latest_revision.sim_session_id)}`}
                            >
                              云仿真验收
                            </Link>
                          ) : null}
                        </div>
                      )}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      {isRunning ? (
                        <>
                          <button
                            type="button"
                            className="btn primary"
                            onClick={() => setActiveId(c.id)}
                          >
                            {activeId === c.id ? "IDE 已展开" : "打开 IDE"}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            disabled={isBusy}
                            onClick={() => void handleStop(c.id)}
                          >
                            休眠
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn primary"
                          disabled={isBusy || atUserRunningLimit || atGlobalLimit}
                          onClick={() => void handleResume(c.id)}
                        >
                          唤醒
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn danger"
                        disabled={isBusy}
                        onClick={() => setConfirmDestroy(c)}
                      >
                        销毁
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
