"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  artifactsApi,
  type PlatformCatalog,
  type PolicyArtifact,
  type PolicyMode,
  type SceneArtifact,
  type ValidationLogLine,
  type ValidationReport,
} from "@/lib/api/artifacts";
import {
  devContainersApi,
  type DevContainerItem,
  type DevContainerQuota,
} from "@/lib/api/devContainers";
import LogTerminal from "./LogTerminal";
import LargeFileUploader from "./LargeFileUploader";

function formatGb(mb: number): string {
  if (mb < 1024) return `${mb} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

export default function DevContainerPanel() {
  const [catalog, setCatalog] = useState<PlatformCatalog | null>(null);
  const [containers, setContainers] = useState<DevContainerItem[]>([]);
  const [quota, setQuota] = useState<DevContainerQuota | null>(null);
  const [scenes, setScenes] = useState<SceneArtifact[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Create form
  const [cName, setCName] = useState("");
  const [cRobot, setCRobot] = useState("g1_dex3");
  const [cImage, setCImage] = useState("mvp/g1-dev-base:1.0");
  const [cGpu, setCGpu] = useState(true);

  // Active embedded IDE & freeze modal & large file uploader & destroy confirmation modal
  const [activeId, setActiveId] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [confirmDestroy, setConfirmDestroy] = useState<DevContainerItem | null>(null);
  const [freezeOpen, setFreezeOpen] = useState(false);
  const [fName, setFName] = useState("");
  const [fVersion, setFVersion] = useState("v1.0.0");
  const [fMode, setFMode] = useState<PolicyMode>("vla_with_sonic");
  const [fEntrypoint, setFEntrypoint] = useState("main:ExampleMyVLAPolicy");
  const [fSceneId, setFSceneId] = useState("");
  const [freezing, setFreezing] = useState(false);

  // Freeze -> smoke validation live terminal
  const [frozenPolicy, setFrozenPolicy] = useState<PolicyArtifact | null>(null);
  const [valJobId, setValJobId] = useState<string | null>(null);
  const [valStatus, setValStatus] = useState<
    "idle" | "queued" | "downloading" | "validating" | "passed" | "failed"
  >("idle");
  const [valLogs, setValLogs] = useState<ValidationLogLine[]>([]);
  const [valReport, setValReport] = useState<ValidationReport | null>(null);
  const closeWsRef = useRef<(() => void) | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [cat, res, scs] = await Promise.all([
        artifactsApi.catalog(),
        devContainersApi.list(),
        artifactsApi.listScenes().catch(() => [] as SceneArtifact[]),
      ]);
      setCatalog(cat);
      setContainers(res.items);
      setQuota(res.quota);
      setScenes(scs);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "无法读取开发容器列表（请确认已登录且 Platform A :8000 已启动）",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      closeWsRef.current?.();
    };
  }, [refresh]);

  const activeContainer =
    containers.find((c) => c.id === activeId && c.status === "RUNNING") ?? null;

  const atUserTotalLimit = quota ? quota.user_total >= quota.user_max_total : false;
  const atUserRunningLimit = quota ? quota.user_running >= quota.user_max_running : false;
  const atGlobalLimit = quota ? quota.global_running >= quota.global_max_running : false;
  const createDisabled = creating || atUserTotalLimit || atUserRunningLimit || atGlobalLimit;
  const createDisabledReason = atUserTotalLimit
    ? `已达单人总数上限 (${quota?.user_total}/${quota?.user_max_total})，请先销毁旧容器`
    : atUserRunningLimit
      ? `已有运行中容器 (${quota?.user_running}/${quota?.user_max_running})，请先休眠`
      : atGlobalLimit
        ? `节点全局并发已满 (${quota?.global_running}/${quota?.global_max_running})`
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
      setNotice(
        `开发容器 ${res.container.id} 已启动（GPU ${res.container.gpu_enabled ? "已挂载" : "未挂载"} · 单卷上限 ${formatGb(res.container.disk_quota_mb)}）。在 IDE 终端阅读 START_HERE.md 后，依次运行 telehub check → telehub sim → telehub real 即可直连仿真与真机。`,
      );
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
      setNotice(`开发容器 ${cid} 已休眠（CPU/内存已释放，/workspace 磁盘数据保留 7 天）。`);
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
      setNotice(`开发容器 ${target.id} 及其 /workspace 持久卷已彻底销毁，配额与磁盘已释放。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "销毁开发容器失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleFreeze = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeContainer) return;
    closeWsRef.current?.();
    setFreezing(true);
    setError("");
    setNotice("");
    setValLogs([]);
    setValReport(null);
    setValStatus("queued");

    try {
      const res = await devContainersApi.freeze(activeContainer.id, {
        artifact_name: fName.trim() || `${activeContainer.name}-snapshot`,
        version: fVersion.trim() || "v1.0.0",
        policy_mode: fMode,
        entrypoint: fEntrypoint.trim(),
        scene_artifact_id: fSceneId ? Number(fSceneId) : null,
        steps: 50,
      });
      setFreezeOpen(false);
      setFrozenPolicy(res.policy);
      setValJobId(res.job_id);
      setNotice(
        `已冻结只读快照「${res.policy.name}」(SHA256: ${res.policy.sha256.slice(0, 12)}…) 并自动提交 B 端无头冒烟验证；你在开发容器内后续修改代码不会影响此冻结版本。`,
      );
      closeWsRef.current = artifactsApi.openValidationWs(res.job_id, {
        onLog: (log) => setValLogs((prev) => [...prev.slice(-299), log]),
        onStatus: (st) => {
          setValStatus(st.status);
          if (st.report) setValReport(st.report);
          if (st.status === "passed") {
            setFrozenPolicy((prev) => (prev ? { ...prev, verified: true } : prev));
          }
        },
        onError: (msg) => setError(msg),
      });
    } catch (err) {
      setValStatus("failed");
      setError(err instanceof Error ? err.message : "冻结并提交验证失败");
    } finally {
      setFreezing(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div
        className="asset-busy"
        style={{
          borderColor: "#bfdbfe",
          background: "#eff6ff",
          color: "#1e40af",
          lineHeight: 1.65,
        }}
      >
        <b>MVP 云端开发直连模式（dev_live · 支持 20 GB+ 双 VLA 常驻显存 · 免冻结重打包）：</b>
        开发容器运行在 B 端 <code>telehub-dev-net</code>，默认开放 <b>GPU</b>、<b>200 GB</b> 持久卷、外网 <code>pip install</code>（同时严格阻断真机 Orin 网段），不强制自动休眠。
        在 IDE 中放入 <code>/workspace/code</code>、<code>/workspace/models</code>、<code>/workspace/scene</code> 后，终端依次执行{" "}
        <code>telehub check</code>（容器内自检）→ <code>telehub sim</code>（直连云仿真并输出链接）→ <code>telehub real</code>（选物理工位并实时核对代码/权重/环境指纹后上真机）。
      </div>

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
            <b>我的运行中：</b>
            <span className="mono">
              {quota.user_running} / {quota.user_max_running}
            </span>
          </span>
          <span style={{ color: "var(--muted)" }}>·</span>
          <span>
            <b>我的总容器数（含休眠）：</b>
            <span className="mono">
              {quota.user_total} / {quota.user_max_total}
            </span>
          </span>
          <span style={{ color: "var(--muted)" }}>·</span>
          <span>
            <b>B 节点全局并发：</b>
            <span className="mono">
              {quota.global_running} / {quota.global_max_running}
            </span>
          </span>
          <span style={{ color: "var(--muted)" }}>·</span>
          <span>
            <b>单卷上限：</b>
            <span className="mono">{formatGb(quota.disk_quota_mb)}</span>
          </span>
          <span
            className="chip"
            style={{ marginLeft: "auto", background: "var(--accent-soft)", color: "var(--accent-strong)" }}
          >
            {quota.gpu_allowed ? "MVP 已开放 GPU（支持 Pick+Place 双 VLA 常驻）" : "CPU-only 模式"}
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
            确认彻底销毁开发容器「{confirmDestroy.name}」({confirmDestroy.id})？
          </div>
          <div style={{ fontSize: 12, color: "var(--text-2)", lineHeight: 1.6 }}>
            销毁将执行 <code>docker rm -f</code> 并<b>永久清空</b>持久卷{" "}
            <code>{confirmDestroy.volume_path || `/data/telehub/workspaces/${confirmDestroy.id}`}</code>
            （当前已占用 <b>{formatGb(confirmDestroy.disk_used_mb)}</b>），此操作不可恢复！若只是暂时离开请使用「休眠」。
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn danger"
              onClick={() => void executeDestroy(confirmDestroy)}
            >
              确认永久销毁并删卷
            </button>
            <button type="button" className="btn" onClick={() => setConfirmDestroy(null)}>
              取消
            </button>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-head" style={{ height: "auto", minHeight: 42, padding: "6px 12px", flexWrap: "wrap", gap: 6 }}>
          <span>新建云端开发容器（Dev Container · {formatGb(quota?.disk_quota_mb ?? 204800)} 持久化 /workspace）</span>
          <div className="sp" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <a
              className="btn primary"
              style={{ height: 26, fontSize: 11.5 }}
              href={devContainersApi.aiAdapterPromptDownloadUrl()}
              download="云端开发容器_AI代码适配提示词.md"
            >
              下载 AI 适配提示词 (.md)
            </a>
            <a
              className="btn"
              style={{ height: 26, fontSize: 11.5 }}
              href={devContainersApi.startHereDownloadUrl()}
              download="START_HERE.md"
            >
              下载 START_HERE.md
            </a>
            <a
              className="btn"
              style={{ height: 26, fontSize: 11.5 }}
              href={devContainersApi.telehubCliDownloadUrl()}
              download="telehub_cli.py"
            >
              下载 telehub CLI
            </a>
            <a
              className="btn"
              style={{ height: 26, fontSize: 11.5 }}
              href={artifactsApi.sdkDownloadUrl()}
              download="tongrobot_vla_sdk.py"
            >
              下载 SDK 模板
            </a>
            <Link
              className="btn"
              style={{ height: 26, fontSize: 11.5 }}
              href="/m/guide?tab=cloud-policy"
            >
              云端开发指南
            </Link>
            <button
              type="button"
              className="btn"
              style={{ height: 26, fontSize: 11.5 }}
              onClick={() => void refresh()}
            >
              刷新
            </button>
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
            <span>目标机器人机型（锁定）</span>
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
            <span>路线 2 基础镜像（用户在此基础上 pip install 适配自己代码）</span>
            <select className="input" value={cImage} onChange={(e) => setCImage(e.target.value)}>
              {(
                catalog?.images.filter((img) => img.selectable !== false) ?? [
                  {
                    id: "mvp/g1-dev-base:1.0",
                    label: "G1 开发者基础镜像 (1.03 GB · CPU-only · 路线 2 构建底座)",
                  },
                ]
              ).map((img) => (
                <option key={img.id} value={img.id}>
                  {img.label} ({img.id})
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
              <span>挂载 GPU（默认开启 · 支持 Pick+Place 双 VLA 常驻推理）</span>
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
              {creating ? "正在拉起容器…" : createDisabledReason || "启动开发容器"}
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
            <span className="chip mono" style={{ background: "#ecfdf5", color: "#15803d", borderColor: "#86efac" }}>
              终端: telehub check → telehub sim → telehub real
            </span>
            <div className="sp" style={{ flexWrap: "wrap" }}>
              <button
                type="button"
                className={`btn ${uploadOpen ? "" : "primary"}`}
                style={{ height: 28, fontSize: 11.5 }}
                onClick={() => setUploadOpen((v) => !v)}
              >
                {uploadOpen ? "收起大文件上传" : "20 GB+ 大文件分片上传"}
              </button>
              {activeContainer.latest_revision?.sim_verified && (
                <Link
                  className="btn primary"
                  style={{ height: 28, fontSize: 11.5 }}
                  href={`/m/workspace?route=real&dev_rev=${encodeURIComponent(activeContainer.latest_revision.id)}`}
                >
                  前往真机选工位 →
                </Link>
              )}
              <button
                type="button"
                className="btn"
                style={{ height: 28, fontSize: 11.5 }}
                disabled={activeContainer.disk_used_mb >= activeContainer.disk_quota_mb}
                title={
                  activeContainer.disk_used_mb >= activeContainer.disk_quota_mb
                    ? "磁盘已满，请先清理临时文件后再冻结"
                    : "可选：仅需要归档为静态 BYOC 策略包时使用；日常开发请直接使用 telehub sim / real"
                }
                onClick={() => {
                  setFName(fName || `${activeContainer.name}-v1`);
                  setFreezeOpen((v) => !v);
                }}
              >
                {freezeOpen ? "收起冻结表单" : "归档冻结（可选 BYOC）"}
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

          {freezeOpen && (
            <form
              onSubmit={(e) => void handleFreeze(e)}
              style={{
                padding: 12,
                borderBottom: "1px solid var(--line)",
                background: "#f8fafc",
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                gap: 10,
                alignItems: "end",
              }}
            >
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span>冻结产物名称</span>
                <input
                  className="input"
                  value={fName}
                  onChange={(e) => setFName(e.target.value)}
                  placeholder="cup-grasp-vla"
                  required
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span>版本号</span>
                <input
                  className="input"
                  value={fVersion}
                  onChange={(e) => setFVersion(e.target.value)}
                  placeholder="v1.0.0"
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span>控制模式</span>
                <select
                  className="input"
                  value={fMode}
                  onChange={(e) => setFMode(e.target.value as PolicyMode)}
                >
                  <option value="vla_with_sonic">模式 A：VLA (64+7+7) + 平台 SONIC</option>
                  <option value="custom_wbc">模式 B：自定义全身 WBC（支持 .pt）</option>
                  <option value="vla_with_custom_wbc">模式 C：VLA + 自定义 WBC</option>
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span>入口类 (module:ClassName)</span>
                <input
                  className="input mono"
                  value={fEntrypoint}
                  onChange={(e) => setFEntrypoint(e.target.value)}
                  required
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span>冒烟挂载场景（可选）</span>
                <select
                  className="input"
                  value={fSceneId}
                  onChange={(e) => setFSceneId(e.target.value)}
                >
                  <option value="">平台默认标准场景</option>
                  {scenes.map((sc) => (
                    <option key={sc.id} value={String(sc.id)}>
                      {sc.name}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <button
                  type="submit"
                  className="btn primary block"
                  style={{ height: 34 }}
                  disabled={freezing}
                >
                  {freezing ? "正在冻结快照…" : "确认冻结并冒烟验证"}
                </button>
              </div>
            </form>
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

      {valJobId && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <LogTerminal
            title={`冻结快照冒烟验签终端 · ${frozenPolicy?.name ?? ""} (${valJobId})`}
            status={valStatus}
            logs={valLogs}
            onClear={() => setValLogs([])}
          />
          {valReport && (
            <div
              className={valReport.passed ? "asset-busy" : "asset-error"}
              style={
                valReport.passed
                  ? {
                      borderColor: "#86efac",
                      background: "#ecfdf5",
                      color: "#15803d",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                      flexWrap: "wrap",
                    }
                  : undefined
              }
            >
              <span>
                <b>{valReport.passed ? "① 冒烟验证通过 (verified)" : "冒烟验证未通过"}</b> ·{" "}
                {valReport.detail}
              </span>
              {valReport.passed && frozenPolicy && (
                <Link
                  className="btn primary"
                  href={`/m/workspace?route=sim&policy=${frozenPolicy.id}`}
                >
                  前往 ② 云仿真交互验收 →
                </Link>
              )}
            </div>
          )}
        </div>
      )}

      <div className="panel">
        <div className="panel-head">
          <span>我的云端开发容器 ({containers.length})</span>
        </div>
        <div className="panel-body">
          {loading ? (
            <p className="prepare-note">正在读取开发容器…</p>
          ) : containers.length === 0 ? (
            <p className="prepare-note">
              暂无开发容器
            </p>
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
                        镜像: {c.base_image_id} · 网关路由: {c.route_path || `/dev-env/${c.id}/`}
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
                            {c.latest_revision.sim_verified ? "② sim 仿真通过" : "② 待云仿真验收"}
                          </span>
                          <span className="mono" style={{ color: "var(--muted)" }}>
                            code:{c.latest_revision.code_sha256.slice(0, 8)} · model:{c.latest_revision.model_version} · scene:{c.latest_revision.scene_version}
                          </span>
                          {c.latest_revision.sim_verified ? (
                            <Link
                              className="btn primary"
                              style={{ height: 24, fontSize: 11, marginLeft: "auto" }}
                              href={`/m/workspace?route=real&dev_rev=${encodeURIComponent(c.latest_revision.id)}`}
                            >
                              前往真机选工位 →
                            </Link>
                          ) : c.latest_revision.check_passed && c.latest_revision.sim_session_id ? (
                            <Link
                              className="btn"
                              style={{ height: 24, fontSize: 11, marginLeft: "auto" }}
                              href={`/m/workspace?route=sim&dev_rev=${encodeURIComponent(c.latest_revision.id)}&session=${encodeURIComponent(c.latest_revision.sim_session_id)}`}
                            >
                              进入云仿真验收 →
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
                            休眠（保留磁盘）
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn primary"
                          disabled={isBusy || atUserRunningLimit || atGlobalLimit}
                          onClick={() => void handleResume(c.id)}
                        >
                          唤醒容器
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
