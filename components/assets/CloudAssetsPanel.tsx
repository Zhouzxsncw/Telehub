"use client";

import { useCallback, useEffect, useState } from "react";
import { artifactsApi, type PlatformCatalog } from "@/lib/api/artifacts";

function copyFallback(text: string): boolean {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export default function CloudAssetsPanel({
  onUseImage,
}: {
  onUseImage?: (imageId: string) => void;
}) {
  const [catalog, setCatalog] = useState<PlatformCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [copiedId, setCopiedId] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setCatalog(await artifactsApi.catalog());
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取平台机型与镜像");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const copy = useCallback((text: string) => {
    const done = () => {
      setCopiedId(text);
      window.setTimeout(() => setCopiedId((cur) => (cur === text ? "" : cur)), 1500);
    };
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      void navigator.clipboard.writeText(text).then(done).catch(() => {
        if (copyFallback(text)) done();
      });
    } else if (copyFallback(text)) {
      done();
    }
  }, []);

  if (loading && !catalog) {
    return <p className="prepare-note">加载中…</p>;
  }
  if (error && !catalog) {
    return <div className="asset-error">{error}</div>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <section className="panel">
        <div className="panel-head">
          <span>机器人机型</span>
        </div>
        <div
          className="panel-body"
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
            gap: 10,
          }}
        >
          {(catalog?.robots ?? []).map((r) => (
            <div
              key={r.id}
              title={r.description || undefined}
              style={{
                border: "1px solid var(--line)",
                borderRadius: 8,
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <strong>{r.name}</strong>
                {r.supports_vla && (
                  <span className="pill ok" style={{ fontSize: 10.5 }}>
                    <span className="dot" />
                    VLA
                  </span>
                )}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <button
                  type="button"
                  className="chip mono"
                  title="点击复制 ID"
                  style={{ cursor: "pointer", fontSize: 10.5 }}
                  onClick={() => copy(r.id)}
                >
                  {copiedId === r.id ? "已复制" : r.id}
                </button>
                <span className="chip mono" style={{ fontSize: 10.5 }}>{r.dof} DoF</span>
                <span className="chip mono" style={{ fontSize: 10.5 }}>{r.control_hz} Hz</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <span>内置镜像</span>
        </div>
        <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {(catalog?.images ?? []).map((img) => {
            const isRoute1 = img.role === "route1_teleop" || img.selectable === false;
            const includes = (img.packages ?? []).filter((pkg) => !/^python(==|\b)/i.test(pkg));
            const details = [
              img.summary,
              img.description,
              ...(img.notes ?? []),
            ].filter(Boolean) as string[];
            return (
              <div
                key={img.id}
                style={{
                  border: "1px solid var(--line)",
                  borderRadius: 10,
                  padding: "10px 12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong>{img.label}</strong>
                    {img.compute && <span className="chip mono" style={{ fontSize: 10.5 }}>{img.compute}</span>}
                    {img.size && <span className="chip mono" style={{ fontSize: 10.5 }}>{img.size}</span>}
                    {img.python && <span className="chip mono" style={{ fontSize: 10.5 }}>Python {img.python}</span>}
                  </div>
                  <span className={`pill ${isRoute1 ? "info" : "ok"}`}>
                    <span className="dot" />
                    {isRoute1 ? "遥操常驻镜像" : "开发容器基座"}
                  </span>
                </div>

                <code
                  className="mono"
                  title="点击复制 ID"
                  style={{ fontSize: 11.5, overflowWrap: "anywhere", cursor: "pointer", color: "var(--text-2)" }}
                  onClick={() => copy(img.id)}
                >
                  {copiedId === img.id ? "已复制" : img.id}
                </code>

                {includes.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <span style={{ fontSize: 11.5, color: "var(--muted)" }}>内置</span>
                    {includes.map((pkg) => (
                      <span key={pkg} className="chip mono" style={{ fontSize: 10.5 }}>{pkg}</span>
                    ))}
                  </div>
                )}
                {img.excludes && img.excludes.length > 0 && (
                  <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                    不含 {img.excludes.join(" · ")}
                  </div>
                )}

                <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                  {!isRoute1 && onUseImage && (
                    <button
                      type="button"
                      className="btn primary"
                      style={{ height: 28, fontSize: 11.5 }}
                      onClick={() => onUseImage(img.id)}
                    >
                      新建容器
                    </button>
                  )}
                  {details.length > 0 && (
                    <details style={{ fontSize: 11.5, color: "var(--muted)" }}>
                      <summary style={{ cursor: "pointer" }}>详情</summary>
                      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6, lineHeight: 1.6 }}>
                        {details.map((line) => (
                          <div key={line}>{line}</div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
