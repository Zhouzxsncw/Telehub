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
import { devContainersApi, type DevContainerItem } from "@/lib/api/devContainers";
import LogTerminal from "./LogTerminal";

export default function DevContainerPanel() {
  const [catalog, setCatalog] = useState<PlatformCatalog | null>(null);
  const [containers, setContainers] = useState<DevContainerItem[]>([]);
  const [scenes, setScenes] = useState<SceneArtifact[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Create form
  const [cName, setCName] = useState("");
  const [cRobot, setCRobot] = useState("g1_dex3");
  const [cImage, setCImage] = useState("tongrobot/base:py310-torch2.4-cu121");
  const [cGpu, setCGpu] = useState(false);

  // Active embedded IDE & freeze modal
  const [activeId, setActiveId] = useState<string | null>(null);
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
      const [cat, list, scs] = await Promise.all([
        artifactsApi.catalog(),
        devContainersApi.list(),
        artifactsApi.listScenes().catch(() => [] as SceneArtifact[]),
      ]);
      setCatalog(cat);
      setContainers(list);
      setScenes(scs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取开发容器列表（请确认已登录且 Platform A :8000 已启动）");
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

  const activeContainer = containers.find((c) => c.id === activeId && c.status === "RUNNING") ?? null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError("");
    setNotice("");
    try {
      const created = await devContainersApi.create({
        name: cName.trim() || `${cRobot} 开发容器`,
        robot_model: cRobot,
        base_image_id: cImage,
        gpu_enabled: cGpu,
      });
      setContainers((prev) => [created, ...prev]);
      setCName("");
      setActiveId(created.id);
      setNotice(`开发容器 ${created.id} 已启动，可在下方嵌入式 IDE 编写代码、拖拽上传与安装依赖。`);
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
      const updated = await devContainersApi.resume(cid);
      setContainers((prev) => prev.map((c) => (c.id === cid ? updated : c)));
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
      const updated = await devContainersApi.stop(cid);
      setContainers((prev) => prev.map((c) => (c.id === cid ? updated : c)));
      if (activeId === cid) setActiveId(null);
      setNotice(`开发容器 ${cid} 已休眠（/workspace 磁盘数据已保留）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "休眠开发容器失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleDestroy = async (cid: string) => {
    if (!window.confirm(`确认彻底销毁开发容器 ${cid} 及其持久卷？此操作不可恢复。`)) return;
    setBusyId(cid);
    setError("");
    try {
      await devContainersApi.destroy(cid);
      setContainers((prev) => prev.filter((c) => c.id !== cid));
      if (activeId === cid) setActiveId(null);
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
          lineHeight: 1.6,
        }}
      >
        <b>开发态与真机态严格分离：</b>
        云端开发容器允许访问外网安装依赖、在网页 VS Code（<code>code-server</code>）中改代码和解压大包，但<b>禁止直连真机</b>；调试完成后点击<b>「冻结版本并提交验证」</b>生成不可变 <code>SHA256</code> 快照，自动进入 <b>① 冒烟验证 → ② 云仿真交互验收 → ③ 真机排他评测</b> 流水线。
      </div>

      {notice && (
        <div
          className="asset-busy"
          style={{ borderColor: "#86efac", background: "#ecfdf5", color: "#15803d" }}
        >
          {notice}
        </div>
      )}
      {error && <div className="asset-error">{error}</div>}

      <div className="panel">
        <div className="panel-head">
          <span>创建云端开发容器（Dev Container · 默认 CPU，30 分钟无活动自动休眠保盘）</span>
          <div className="sp">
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
            gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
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
              placeholder="例如 g1-vla-dev"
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
            <span>平台预置基础镜像（内置 code-server）</span>
            <select className="input" value={cImage} onChange={(e) => setCImage(e.target.value)}>
              {(
                catalog?.images ?? [
                  {
                    id: "tongrobot/base:py310-torch2.4-cu121",
                    label: "PyTorch 2.4 + CUDA 12.1 (VLA 推荐)",
                  },
                ]
              ).map((img) => (
                <option key={img.id} value={img.id}>
                  {img.label} ({img.id})
                </option>
              ))}
            </select>
          </label>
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
            <span>按需挂载 GPU（仅调试推理时勾选）</span>
          </label>
          <div>
            <button
              type="submit"
              className="btn primary block"
              style={{ height: 34 }}
              disabled={creating}
            >
              {creating ? "正在拉起容器…" : "启动开发容器"}
            </button>
          </div>
        </form>
      </div>

      {activeContainer && (
        <div className="panel">
          <div className="panel-head" style={{ height: "auto", minHeight: 44, padding: "6px 12px", flexWrap: "wrap" }}>
            <span className="mono" style={{ fontWeight: 600 }}>
              IDE · {activeContainer.name} ({activeContainer.id})
            </span>
            <span className="chip">{activeContainer.base_image_id}</span>
            <div className="sp" style={{ flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn primary"
                style={{ height: 28, fontSize: 11.5 }}
                onClick={() => {
                  setFName(fName || `${activeContainer.name}-v1`);
                  setFreezeOpen((v) => !v);
                }}
              >
                {freezeOpen ? "收起冻结表单" : "冻结版本并提交验证"}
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
                  <option value="custom_wbc">模式 B：自定义全身 WBC</option>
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
              暂无开发容器。在上方勾选目标机型与基础镜像启动容器，即可在网页中直接拖拽上传大包、编辑代码、<code>pip install</code> 并一键冻结发布。
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {containers.map((c) => {
                const isRunning = c.status === "RUNNING";
                const isBusy = busyId === c.id;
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
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong>{c.name}</strong>
                        <span className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
                          {c.id}
                        </span>
                        <span className={`pill ${isRunning ? "ok" : "warn"}`}>
                          <span className="dot" />
                          {c.status}
                        </span>
                        <span className="chip">{c.robot_model}</span>
                        {c.gpu_enabled && <span className="chip">GPU</span>}
                      </div>
                      <div className="mono" style={{ fontSize: 11.5, color: "var(--muted)" }}>
                        镜像: {c.base_image_id} · 节点: {c.edge_b_host}
                        {c.volume_path ? ` · 卷: ${c.volume_path}` : ""}
                      </div>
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
                          disabled={isBusy}
                          onClick={() => void handleResume(c.id)}
                        >
                          唤醒容器
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn"
                        disabled={isBusy}
                        onClick={() => void handleDestroy(c.id)}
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
