"use client";

import { useCallback, useEffect, useState } from "react";
import { artifactsApi, type PlatformCatalog } from "@/lib/api/artifacts";

export default function CloudAssetsPanel() {
  const [catalog, setCatalog] = useState<PlatformCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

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

  if (loading && !catalog) {
    return <p className="prepare-note">加载中…</p>;
  }
  if (error && !catalog) {
    return <div className="asset-error">{error}</div>;
  }

  return (
    <div className="route-grid">
      <div className="panel">
        <div className="panel-head">
          <span>机器人机型</span>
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
            </div>
          ))}
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <span>内置镜像</span>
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
                    {isRoute1 ? "路线 1 · 遥操专用" : "路线 2 · 开发者基座"}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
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
  );
}
