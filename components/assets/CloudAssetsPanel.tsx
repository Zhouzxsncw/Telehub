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
import LogTerminal from "./LogTerminal";

type CloudTab = "policies" | "scenes" | "catalog";

export default function CloudAssetsPanel({
  activeTab,
}: {
  activeTab: CloudTab;
}) {
  const [catalog, setCatalog] = useState<PlatformCatalog | null>(null);
  const [policies, setPolicies] = useState<PolicyArtifact[]>([]);
  const [scenes, setScenes] = useState<SceneArtifact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Policy upload form
  const [pName, setPName] = useState("");
  const [pVersion, setPVersion] = useState("v1.0.0");
  const [pRobot, setPRobot] = useState("g1_dex3");
  const [pImage, setPImage] = useState("mvp/g1-dev-base:1.0");
  const [pMode, setPMode] = useState<PolicyMode>("vla_with_sonic");
  const [pEntrypoint, setPEntrypoint] = useState("main:ExampleMyVLAPolicy");
  const [pFile, setPFile] = useState<File | null>(null);
  const [pUploading, setPUploading] = useState(false);

  // Scene upload form
  const [sName, setSName] = useState("");
  const [sRobot, setSRobot] = useState("g1_dex3");
  const [sFile, setSFile] = useState<File | null>(null);
  const [sUploading, setSUploading] = useState(false);

  // Validation terminal state
  const [valJobId, setValJobId] = useState<string | null>(null);
  const [valPolicyName, setValPolicyName] = useState("");
  const [valStatus, setValStatus] = useState<"idle" | "queued" | "downloading" | "validating" | "passed" | "failed">("idle");
  const [valLogs, setValLogs] = useState<ValidationLogLine[]>([]);
  const [valReport, setValReport] = useState<ValidationReport | null>(null);
  const [valSceneId, setValSceneId] = useState<string>("");
  const closeWsRef = useRef<(() => void) | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [cat, pols, scs] = await Promise.all([
        artifactsApi.catalog(),
        artifactsApi.listPolicies(),
        artifactsApi.listScenes(),
      ]);
      setCatalog(cat);
      setPolicies(pols);
      setScenes(scs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取云端资产与目录（请确认 Platform A :8000 已启动）");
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

  const handleUploadPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pFile) {
      setError("请选择策略包 .zip / .tar.gz / .tgz 文件");
      return;
    }
    setPUploading(true);
    setError("");
    setNotice("");
    try {
      const created = await artifactsApi.uploadPolicy({
        file: pFile,
        name: pName.trim() || pFile.name.replace(/\.(?:zip|tar\.gz|tgz)$/i, ""),
        version: pVersion.trim() || "v1",
        robot_model: pRobot,
        image_id: pImage,
        policy_mode: pMode,
        entrypoint: pEntrypoint.trim(),
      });
      setPolicies((prev) => [created, ...prev]);
      setPName("");
      setPFile(null);
      setNotice(
        created.verified
          ? `策略「${created.name}」上传成功，已自动继承同 SHA256 永久通行证 (verified)！`
          : `策略「${created.name}」上传成功（SHA256: ${created.sha256.slice(0, 12)}…），请点击「冒烟验签」解锁真机评测。`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "策略包上传失败");
    } finally {
      setPUploading(false);
    }
  };

  const handleUploadScene = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sFile) {
      setError("请选择自定义环境场景 .zip / .tar.gz / .tgz 文件");
      return;
    }
    setSUploading(true);
    setError("");
    setNotice("");
    try {
      const created = await artifactsApi.uploadScene({
        file: sFile,
        name: sName.trim() || sFile.name.replace(/\.(?:zip|tar\.gz|tgz)$/i, ""),
        robot_model: sRobot,
      });
      setScenes((prev) => [created, ...prev]);
      setSName("");
      setSFile(null);
      setNotice(`云仿真场景包「${created.name}」已上传（SHA256: ${created.sha256.slice(0, 12)}…）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "场景包上传失败");
    } finally {
      setSUploading(false);
    }
  };

  const handleValidatePolicy = async (policy: PolicyArtifact) => {
    closeWsRef.current?.();
    setError("");
    setNotice("");
    setValLogs([]);
    setValReport(null);
    setValPolicyName(`${policy.name} (${policy.version})`);
    setValStatus("queued");

    try {
      const res = await artifactsApi.startValidation(policy.id, {
        scene_artifact_id: valSceneId ? Number(valSceneId) : null,
        steps: 50,
      });
      setValJobId(res.job_id);
      closeWsRef.current = artifactsApi.openValidationWs(res.job_id, {
        onLog: (log) => setValLogs((prev) => [...prev.slice(-299), log]),
        onStatus: (st) => {
          setValStatus(st.status);
          if (st.report) setValReport(st.report);
          if (st.status === "passed" || st.status === "failed") {
            void refresh();
          }
        },
        onError: (msg) => setError(msg),
      });
    } catch (err) {
      setValStatus("failed");
      setError(err instanceof Error ? err.message : "启动冒烟验签失败");
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {notice && (
        <div
          className="asset-busy"
          style={{ borderColor: "#86efac", background: "#ecfdf5", color: "#15803d" }}
        >
          {notice}
        </div>
      )}
      {error && <div className="asset-error">{error}</div>}

      {activeTab === "policies" && (
        <>
          <div className="panel">
            <div className="panel-head">
              <span>上传用户策略包（BYOC · 支持 .pt / .pth / .safetensors / .onnx，无需传 Docker 镜像）</span>
              <div className="sp" style={{ display: "flex", gap: 6 }}>
                <Link
                  className="btn"
                  href="/m/guide?tab=cloud-policy"
                  style={{ height: 26, fontSize: 11.5 }}
                >
                  契约与 .pt / .onnx 适配指南
                </Link>
                <a
                  className="btn"
                  href={artifactsApi.sdkDownloadUrl()}
                  download="tongrobot_vla_sdk.py"
                  style={{ height: 26, fontSize: 11.5 }}
                >
                  下载 tongrobot_vla_sdk.py 模板
                </a>
              </div>
            </div>
            <form
              className="panel-body"
              onSubmit={(e) => void handleUploadPolicy(e)}
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                gap: 12,
                alignItems: "end",
              }}
            >
              <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
                <span style={{ whiteSpace: "nowrap" }}>策略名称</span>
                <input
                  className="input"
                  value={pName}
                  onChange={(e) => setPName(e.target.value)}
                  placeholder="例如 cup-grasp-vla"
                  required
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
                <span style={{ whiteSpace: "nowrap" }}>版本号</span>
                <input
                  className="input"
                  value={pVersion}
                  onChange={(e) => setPVersion(e.target.value)}
                  placeholder="v1.0.0"
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
                <span style={{ whiteSpace: "nowrap" }}>绑定目标机型（平台锁定）</span>
                <select className="input" value={pRobot} onChange={(e) => setPRobot(e.target.value)}>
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
                <span style={{ whiteSpace: "nowrap" }}>路线 2 开发者基础镜像（用户基于此构建环境）</span>
                <select className="input" value={pImage} onChange={(e) => setPImage(e.target.value)}>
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
              <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
                <span style={{ whiteSpace: "nowrap" }}>控制模式</span>
                <select
                  className="input"
                  value={pMode}
                  onChange={(e) => setPMode(e.target.value as PolicyMode)}
                >
                  <option value="vla_with_sonic">模式 A：VLA (64+7+7) + 平台 SONIC（推荐）</option>
                  <option value="custom_wbc">模式 B：自定义全身 WBC</option>
                  <option value="vla_with_custom_wbc">模式 C：VLA + 自定义 WBC</option>
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
                <span style={{ whiteSpace: "nowrap" }}>入口类 (module:ClassName)</span>
                <input
                  className="input mono"
                  value={pEntrypoint}
                  onChange={(e) => setPEntrypoint(e.target.value)}
                  placeholder="main:ExampleMyVLAPolicy"
                  required
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
                <span style={{ whiteSpace: "nowrap" }}>策略代码 + 权重包 (.zip / .tar.gz)</span>
                <input
                  className="input"
                  style={{ padding: "5px 8px", height: 34 }}
                  type="file"
                  accept=".zip,.tar.gz,.tgz"
                  onChange={(e) => setPFile(e.target.files?.[0] ?? null)}
                  required
                />
              </label>
              <div style={{ display: "flex", alignItems: "flex-end" }}>
                <button type="submit" className="btn primary block" style={{ height: 34 }} disabled={pUploading}>
                  {pUploading ? "正在上传并计算 SHA256…" : "上传策略包"}
                </button>
              </div>
            </form>
          </div>

          {valJobId && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <LogTerminal
                title={`云仿真冒烟验签终端 · ${valPolicyName} (${valJobId})`}
                status={valStatus}
                logs={valLogs}
                onClear={() => setValLogs([])}
              />
              {valReport && (
                <div
                  className={valReport.passed ? "asset-busy" : "asset-error"}
                  style={
                    valReport.passed
                      ? { borderColor: "#86efac", background: "#ecfdf5", color: "#15803d" }
                      : undefined
                  }
                >
                  <b>{valReport.passed ? "验签通过 (verified 永久通行证已生效)" : "验签未通过"}</b> ·{" "}
                  {valReport.detail}
                  {valReport.avg_step_ms != null && (
                    <span className="mono">
                      {" "}
                      | avg {valReport.avg_step_ms} ms
                      {valReport.p95_step_ms != null ? ` / p95 ${valReport.p95_step_ms} ms` : ""}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="panel">
            <div className="panel-head" style={{ height: "auto", minHeight: 42, padding: "6px 12px", flexWrap: "wrap" }}>
              <span>已上传策略包 ({policies.length})</span>
              <div className="sp" style={{ flexWrap: "wrap" }}>
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 11.5,
                    color: "var(--muted)",
                    whiteSpace: "nowrap",
                  }}
                >
                  <span>验签挂载场景：</span>
                  <select
                    className="input"
                    style={{
                      height: 28,
                      padding: "0 24px 0 8px",
                      lineHeight: "26px",
                      fontSize: 12,
                      width: 200,
                    }}
                    value={valSceneId}
                    onChange={(e) => setValSceneId(e.target.value)}
                  >
                    <option value="">平台默认标准场景</option>
                    {scenes.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 28, padding: "0 10px", fontSize: 11.5 }}
                  onClick={() => void refresh()}
                >
                  刷新
                </button>
              </div>
            </div>
            <div className="panel-body">
              {loading ? (
                <p className="prepare-note">正在加载策略列表…</p>
              ) : policies.length === 0 ? (
                <p className="prepare-note">
                  暂无云端策略包。打包 <code>main.py</code> + 权重（<code>.pt</code>/<code>.safetensors</code>/<code>.onnx</code>）+{" "}
                  <code>manifest.yaml</code> 为 <code>.zip</code> 后即可上传并冒烟验签。
                </p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {policies.map((pol) => (
                    <div
                      key={pol.id}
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
                          <strong>{pol.name}</strong>
                          <span className="mono" style={{ fontSize: 11, color: "var(--muted)" }}>
                            {pol.version}
                          </span>
                          <span className={`pill ${pol.verified ? "ok" : "warn"}`}>
                            <span className="dot" />
                            {pol.verified ? "① 冒烟通过" : "① 待冒烟验签"}
                          </span>
                          <span className={`pill ${pol.sim_verified ? "ok" : pol.verified ? "info" : "purple"}`}>
                            <span className="dot" />
                            {pol.sim_verified
                              ? "② 云仿真通过 · 可上真机"
                              : pol.verified
                                ? "② 待云仿真交互验收"
                                : "② 待解锁"}
                          </span>
                          {pol.source_type === "dev_freeze" && (
                            <span className="chip">容器冻结快照</span>
                          )}
                          <span className="chip">{pol.robot_model}</span>
                          <span className="chip">{pol.policy_mode}</span>
                        </div>
                        <div className="mono" style={{ fontSize: 11.5, color: "var(--muted)" }}>
                          镜像: {pol.frozen_image_id || pol.image_id} · 入口: {pol.entrypoint} · SHA256: {pol.sha256.slice(0, 12)}… · 上传者: {pol.owner}
                        </div>
                        {pol.validation_report?.detail && (
                          <div style={{ fontSize: 11.5, color: pol.verified ? "#15803d" : "#b91c1c" }}>
                            最近报告：{pol.validation_report.detail}
                            {pol.validation_report.avg_step_ms != null &&
                              ` (avg ${pol.validation_report.avg_step_ms} ms)`}
                          </div>
                        )}
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className={`btn ${!pol.verified ? "primary" : ""}`}
                          onClick={() => void handleValidatePolicy(pol)}
                          disabled={valStatus === "downloading" || valStatus === "validating"}
                        >
                          {pol.verified ? "重新冒烟验签" : "① 无头冒烟验签"}
                        </button>
                        {pol.verified && (
                          <Link
                            className={`btn ${!pol.sim_verified ? "primary" : ""}`}
                            href={`/m/workspace?route=sim&policy=${pol.id}`}
                          >
                            {pol.sim_verified ? "云仿真测试" : "② 去云仿真验收 →"}
                          </Link>
                        )}
                        {pol.verified && pol.sim_verified && (
                          <Link
                            className="btn primary"
                            href={`/m/workspace?route=real&policy=${pol.id}`}
                          >
                            ③ 去真机评测 →
                          </Link>
                        )}
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            if (!window.confirm(`确认删除策略「${pol.name}」？`)) return;
                            void artifactsApi.deletePolicy(pol.id).then(() => refresh());
                          }}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {activeTab === "scenes" && (
        <>
          <div className="panel">
            <div className="panel-head">
              <span>上传自定义云仿真环境包（BYOS · B 端启动时强制挂载平台锁定机器人本体）</span>
            </div>
            <form
              className="panel-body"
              onSubmit={(e) => void handleUploadScene(e)}
              style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}
            >
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                场景名称
                <input
                  className="input"
                  value={sName}
                  onChange={(e) => setSName(e.target.value)}
                  placeholder="例如 table-cup-grasp-env"
                  required
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                适配机器人机型
                <select className="input" value={sRobot} onChange={(e) => setSRobot(e.target.value)}>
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
                <span style={{ whiteSpace: "nowrap" }}>环境 XML + Mesh (.zip / .tar.gz)</span>
                <input
                  className="input"
                  style={{ padding: "5px 8px", height: 34 }}
                  type="file"
                  accept=".zip,.tar.gz,.tgz"
                  onChange={(e) => setSFile(e.target.files?.[0] ?? null)}
                  required
                />
              </label>
              <div style={{ display: "flex", alignItems: "flex-end" }}>
                <button type="submit" className="btn primary block" style={{ height: 34 }} disabled={sUploading}>
                  {sUploading ? "正在上传…" : "上传场景包"}
                </button>
              </div>
            </form>
          </div>

          <div className="panel">
            <div className="panel-head">
              <span>已上传云仿真场景包 ({scenes.length})</span>
            </div>
            <div className="panel-body">
              {scenes.length === 0 ? (
                <p className="prepare-note">暂无自定义云端场景包，云仿真与冒烟验证将默认使用平台标准场景。</p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {scenes.map((sc) => (
                    <div
                      key={sc.id}
                      style={{
                        border: "1px solid var(--line)",
                        borderRadius: 10,
                        padding: 12,
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                      }}
                    >
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <strong>{sc.name}</strong>
                          <span className="chip">{sc.robot_model}</span>
                          <span className={`pill ${sc.verified ? "ok" : "purple"}`}>
                            <span className="dot" />
                            {sc.verified ? "已通过仿真验签" : "待验证"}
                          </span>
                        </div>
                        <div className="mono" style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
                          SHA256: {sc.sha256.slice(0, 12)}… · 上传者: {sc.owner}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          if (!window.confirm(`确认删除场景「${sc.name}」？`)) return;
                          void artifactsApi.deleteScene(sc.id).then(() => refresh());
                        }}
                      >
                        删除
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {activeTab === "catalog" && (
        <div className="route-grid">
          <div className="panel">
            <div className="panel-head">
              <span>平台锁定机器人机型（关节序与观测 Schema 锁定）</span>
            </div>
            <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {(catalog?.robots ?? []).map((r) => (
                <div key={r.id} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong>{r.name}</strong>
                    <span className="mono" style={{ fontSize: 11 }}>
                      {r.id} · {r.control_hz} Hz
                    </span>
                  </div>
                  <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--muted)" }}>{r.description}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <span>B 端实际内置镜像（共 2 套 · 路线 1 遥操与路线 2 开发严格解耦）</span>
            </div>
            <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {(catalog?.images ?? []).map((img) => {
                const isRoute1 = img.role === "route1_teleop" || img.selectable === false;
                return (
                  <div key={img.id} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong className="mono" style={{ fontSize: 12.5 }}>
                          {img.id}
                        </strong>
                        {img.size && (
                          <span className="chip mono" style={{ fontSize: 10.5 }}>
                            {img.size}
                          </span>
                        )}
                      </div>
                      <span className={`pill ${isRoute1 ? "info" : "ok"}`}>
                        <span className="dot" />
                        {isRoute1 ? "路线 1 常驻遥操专用 · 系统托管" : "路线 2 开发者基座 · 可基于此构建"}
                      </span>
                    </div>
                    <p style={{ margin: "6px 0 8px", fontSize: 12, color: "var(--muted)", lineHeight: 1.55 }}>
                      {img.description}
                    </p>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {img.packages.map((pkg) => (
                        <span key={pkg} className="chip mono" style={{ fontSize: 10.5 }}>
                          {pkg}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
