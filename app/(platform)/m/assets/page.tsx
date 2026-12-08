"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import CloudAssetsPanel from "@/components/assets/CloudAssetsPanel";
import DevContainerPanel from "@/components/assets/DevContainerPanel";
import SimStage from "@/components/sim/SimStage";
import { BUILTIN_ROBOT, BUILTIN_SCENE } from "@/lib/sim/builtin";
import { fileMapFromXml, SimEngine, type SimAssetFiles } from "@/lib/sim/engine";
import {
  G1_ROBOT_ENTRY,
  G1_ROBOT_ID,
  G1_ROBOT_MJB_URL,
  G1_ROBOT_NAME,
  G1_ROBOT_STATS,
  G1_SCENE_ENTRY,
  G1_SCENE_ID,
  G1_SCENE_NAME,
  G1_SCENE_STATS,
  G1_SCENE_XML,
} from "@/lib/sim/g1";
import { parseSimFile } from "@/lib/sim/parse";
import {
  deleteStoredAsset,
  listStoredAssets,
  saveStoredAsset,
  updateStoredAssetThumb,
  type AssetKind,
  type AssetStats,
} from "@/lib/sim/store";

const KIND_LABEL: Record<AssetKind, string> = {
  robot: "机器人",
  scene: "场景",
  environment: "环境",
  bundle: "整包",
};

const TABS: { key: "all" | AssetKind; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "robot", label: "机器人" },
  { key: "scene", label: "场景" },
  { key: "environment", label: "环境" },
  { key: "bundle", label: "整包" },
];

type AssetItem = {
  id: string;
  name: string;
  subtitle: string;
  entry: string;
  files?: SimAssetFiles;
  mjbUrl?: string;
  sandboxHref?: string;
  kind: AssetKind;
  builtin?: boolean;
  tags: string[];
  thumb?: string;
  stats?: AssetStats | null;
};

function builtinItems(): AssetItem[] {
  return [
    {
      id: G1_ROBOT_ID,
      name: "Unitree G1 · 43 轴 (Dex3-1)",
      subtitle: "人形机器人 · 29 DoF + Dex3-1 灵巧手 · 内置 50Hz ONNX 行走策略",
      entry: G1_ROBOT_ENTRY,
      kind: "robot",
      builtin: true,
      sandboxHref: "/m/sandbox?model=g1-full",
      tags: ["MJCF", "宇树", "人形", "ONNX", "内置"],
      stats: G1_ROBOT_STATS,
      mjbUrl: G1_ROBOT_MJB_URL,
    },
    {
      id: "builtin-g1-body",
      name: "Unitree G1 · 29 轴 (固定手指)",
      subtitle: "人形机器人 · 29 DoF 轻量化模型 · 内置 50Hz ONNX 行走策略",
      entry: "g1_29dof_fixed_fingers.xml",
      kind: "robot",
      builtin: true,
      sandboxHref: "/m/sandbox?model=g1-body",
      tags: ["MJCF", "宇树", "人形", "ONNX", "内置"],
      mjbUrl: G1_ROBOT_MJB_URL,
    },
    {
      id: "builtin-go2",
      name: "Unitree Go2 · 四足机器人 (12 轴)",
      subtitle: "四足运动模型 · 本地 WASM 物理仿真与 PD 站立",
      entry: "unitree_go2/scene.xml",
      kind: "robot",
      builtin: true,
      sandboxHref: "/m/sandbox?model=go2",
      tags: ["MJCF", "宇树", "四足", "内置"],
    },
    {
      id: "builtin-h1",
      name: "Unitree H1 · 全尺寸人形 (19 轴)",
      subtitle: "全尺寸人形模型 · 本地 WASM 物理仿真与 PD 站立",
      entry: "unitree_h1/scene.xml",
      kind: "robot",
      builtin: true,
      sandboxHref: "/m/sandbox?model=h1",
      tags: ["MJCF", "宇树", "人形", "内置"],
    },
    {
      id: BUILTIN_ROBOT.id,
      name: BUILTIN_ROBOT.name,
      subtitle: "6-DoF 桌面级机械臂与夹爪（支持本地沙盒直接打开）",
      entry: BUILTIN_ROBOT.entry,
      files: fileMapFromXml(BUILTIN_ROBOT.xml, BUILTIN_ROBOT.entry),
      kind: "robot",
      builtin: true,
      sandboxHref: `/m/sandbox?builtin=${encodeURIComponent(BUILTIN_ROBOT.id)}`,
      tags: ["MJCF", "机械臂", "内置"],
      stats: BUILTIN_ROBOT.stats,
    },
    {
      id: G1_SCENE_ID,
      name: G1_SCENE_NAME,
      subtitle: "标准空旷地面仿真环境（默认 G1 地面场景）",
      entry: G1_SCENE_ENTRY,
      files: fileMapFromXml(G1_SCENE_XML, G1_SCENE_ENTRY),
      kind: "scene",
      builtin: true,
      sandboxHref: "/m/sandbox?model=g1-full",
      tags: ["MJCF", "地面场景", "内置"],
      stats: G1_SCENE_STATS,
    },
    {
      id: BUILTIN_SCENE.id,
      name: BUILTIN_SCENE.name,
      subtitle: "桌面与方块抓取测试场景（支持本地沙盒直接打开）",
      entry: BUILTIN_SCENE.entry,
      files: fileMapFromXml(BUILTIN_SCENE.xml, BUILTIN_SCENE.entry),
      kind: "scene",
      builtin: true,
      sandboxHref: `/m/sandbox?builtin=${encodeURIComponent(BUILTIN_SCENE.id)}`,
      tags: ["MJCF", "桌面场景", "内置"],
      stats: BUILTIN_SCENE.stats,
    },
  ];
}

function newId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `asset_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function ThumbPlaceholder({ kind }: { kind: AssetKind }) {
  return (
    <div className="plaza-thumb-placeholder">
      <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4">
        {kind === "robot" ? (
          <>
            <rect x="7" y="4" width="10" height="7" rx="2" />
            <path d="M9 11v6m6-6v6M5 13h2m10 0h2M9 17h6" />
          </>
        ) : (
          <>
            <path d="M3 17l9-5 9 5-9 4-9-4z" />
            <path d="M3 12l9-5 9 5" />
          </>
        )}
      </svg>
      <span>{KIND_LABEL[kind]}</span>
    </div>
  );
}

export default function AssetsPage() {
  const [section, setSection] = useState<"policies" | "dev" | "scenes" | "catalog" | "local">("policies");
  const [items, setItems] = useState<AssetItem[]>(builtinItems);
  const [tab, setTab] = useState<"all" | AssetKind>("all");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadKind, setUploadKind] = useState<AssetKind>("robot");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let cancelled = false;
    setItems((prev) =>
      prev.map((item) => {
        if (!item.builtin || item.thumb) return item;
        try {
          const cached = localStorage.getItem(`telehub_thumb_${item.id}`);
          return cached ? { ...item, thumb: cached } : item;
        } catch {
          return item;
        }
      }),
    );
    listStoredAssets()
      .then((rows) => {
        if (cancelled) return;
        setItems((prev) => [
          ...prev,
          ...rows.map((row) => {
            const kind = row.kind ?? "bundle";
            return {
              id: row.id,
              name: row.name,
              subtitle: `${KIND_LABEL[kind]} · ${row.entry}`,
              entry: row.entry,
              files: { entry: row.entry, files: row.files },
              kind,
              tags: ["MJCF", "本地上传"],
              thumb: row.thumb,
              stats: row.stats,
            };
          }),
        ]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleFile = useCallback(
    async (file: File) => {
      setError("");
      setBusy("解析资产…");
      try {
        const parsed = await parseSimFile(file);
        setBusy("构建并校验（加载 MuJoCo）…");
        const engine = await SimEngine.create(parsed);
        const stats = engine.stats;
        engine.dispose();

        const id = newId();
        const name = file.name.replace(/\.(zip|xml)$/i, "");
        const assetStats: AssetStats = {
          nbody: stats.nbody,
          njnt: stats.njnt,
          nq: stats.nq,
          ngeom: stats.ngeom,
          nmesh: stats.nmesh,
          nu: stats.nu,
        };
        await saveStoredAsset({
          id,
          name,
          entry: parsed.entry,
          files: parsed.files,
          createdAt: Date.now(),
          stats: assetStats,
          kind: uploadKind,
        });
        setItems((prev) => [
          {
            id,
            name,
            subtitle: `${KIND_LABEL[uploadKind]} · ${parsed.entry}`,
            entry: parsed.entry,
            files: parsed,
            kind: uploadKind,
            tags: ["MJCF", "本地上传"],
            stats: assetStats,
          },
          ...prev,
        ]);
        setUploadOpen(false);
        setPreviewId(id);
        setTab("all");
        setBusy("");
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setBusy("");
      }
    },
    [uploadKind],
  );

  const onDelete = async (item: AssetItem) => {
    if (item.builtin) return;
    if (!window.confirm(`删除资产「${item.name}」？`)) return;
    await deleteStoredAsset(item.id);
    setItems((prev) => prev.filter((i) => i.id !== item.id));
    if (previewId === item.id) setPreviewId(null);
  };

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      if (tab !== "all" && item.kind !== tab) continue;
      for (const t of item.tags) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries());
  }, [items, tab]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (tab !== "all" && item.kind !== tab) return false;
      if (activeTag && !item.tags.includes(activeTag)) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.entry.toLowerCase().includes(q) ||
        item.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [items, tab, activeTag, query]);

  const previewItem = useMemo(
    () => (previewId ? items.find((i) => i.id === previewId) ?? null : null),
    [items, previewId],
  );

  const countOf = (key: "all" | AssetKind) =>
    key === "all" ? items.length : items.filter((i) => i.kind === key).length;

  const useHref = (item: AssetItem) => {
    if (item.sandboxHref) return item.sandboxHref;
    if (!item.builtin) return `/m/sandbox?asset=${encodeURIComponent(item.id)}`;
    return "/m/sandbox";
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>资产与策略库 (Assets)</h1>
        <p>统一管理云端策略包 (BYOC 验签)、云仿真场景 (BYOS)、平台基础镜像与浏览器本地 WASM 资产</p>
        <div className="sp">
          <Link className="btn" href="/m/sandbox">
            打开本地沙盒
          </Link>
          {section === "local" && (
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setError("");
                setUploadOpen(true);
              }}
            >
              上传本地 WASM 资产
            </button>
          )}
        </div>
      </div>

      <div className="plaza-pills" style={{ marginBottom: 14 }}>
        {(
          [
            { key: "policies", label: "云端策略包 (快速上传 & 验签)" },
            { key: "dev", label: "云端开发容器 (Dev Container)" },
            { key: "scenes", label: "云端仿真场景 (BYOS)" },
            { key: "catalog", label: "平台机型与基础镜像" },
            { key: "local", label: "本地 WASM 资产库 (3D 预览)" },
          ] as const
        ).map((s) => (
          <button
            key={s.key}
            type="button"
            className={`plaza-pill${section === s.key ? " active" : ""}`}
            onClick={() => setSection(s.key)}
          >
            <span>{s.label}</span>
          </button>
        ))}
      </div>

      {section === "dev" ? (
        <DevContainerPanel />
      ) : section !== "local" ? (
        <CloudAssetsPanel activeTab={section} />
      ) : (
        <>
          <div className="plaza-toolbar" style={{ marginBottom: 14 }}>
        <div className="plaza-row">
          <div className="plaza-pills">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                className={`plaza-pill${tab === t.key ? " active" : ""}`}
                onClick={() => {
                  setTab(t.key);
                  setActiveTag(null);
                }}
              >
                <span>{t.label}</span>
                <span className="plaza-pill-count">{countOf(t.key)}</span>
              </button>
            ))}
          </div>

          <input
            type="search"
            className="plaza-search"
            placeholder="搜索名称、文件或标签…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {allTags.length > 0 && (
          <div className="plaza-tags">
            <span className="plaza-tags-label">标签</span>
            {allTags.map(([tag, count]) => (
              <button
                key={tag}
                type="button"
                className={`plaza-tag-btn${activeTag === tag ? " active" : ""}`}
                onClick={() => setActiveTag((cur) => (cur === tag ? null : tag))}
              >
                <span>{tag}</span>
                <span style={{ opacity: 0.65 }}>{count}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {filtered.length === 0 ? (
        <section className="panel">
          <div
            className="panel-body"
            style={{ minHeight: 180, display: "grid", placeItems: "center", color: "var(--muted)" }}
          >
            没有匹配的仿真资产
          </div>
        </section>
      ) : (
        <div className="plaza-grid">
          {filtered.map((item) => {
            const showImg = item.thumb && !brokenThumbs[item.id];
            return (
              <article key={item.id} className="plaza-card">
                <div className="plaza-thumb" onClick={() => setPreviewId(item.id)}>
                  <span className="plaza-badge">{KIND_LABEL[item.kind]}</span>
                  {showImg ? (
                    <img
                      src={item.thumb}
                      alt={item.name}
                      onError={() => setBrokenThumbs((prev) => ({ ...prev, [item.id]: true }))}
                    />
                  ) : (
                    <ThumbPlaceholder kind={item.kind} />
                  )}
                  <button
                    type="button"
                    className="plaza-view-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPreviewId(item.id);
                    }}
                  >
                    查看 3D
                  </button>
                </div>

                <div className="plaza-body">
                  <div className="plaza-title" title={item.name}>
                    {item.name}
                  </div>
                  <div className="plaza-sub" title={item.subtitle}>
                    {item.subtitle}
                  </div>
                  <div className="plaza-card-tags">
                    {item.tags.slice(0, 4).map((t) => (
                      <span key={t} className="plaza-card-tag">
                        {t}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="plaza-actions">
                  <Link className="btn primary" href={useHref(item)}>
                    在本地沙盒打开
                  </Link>
                  {(item.files || item.mjbUrl) && (
                    <button type="button" className="btn" onClick={() => setPreviewId(item.id)}>
                      查看 3D
                    </button>
                  )}
                  {!item.builtin ? (
                    <button
                      type="button"
                      className="plaza-link-btn"
                      onClick={() => void onDelete(item)}
                    >
                      删除
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="plaza-link-btn"
                      onClick={() => setPreviewId(item.id)}
                    >
                      详情
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {previewItem && (
        <div
          className="plaza-modal-backdrop"
          onClick={() => setPreviewId(null)}
          role="dialog"
          aria-modal="true"
        >
          <div className="plaza-modal" onClick={(e) => e.stopPropagation()}>
            <div className="plaza-modal-head">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <h2>{previewItem.name}</h2>
                <span className="tag-mini">{KIND_LABEL[previewItem.kind]}</span>
                {previewItem.builtin && <span className="tag-mini">内置</span>}
              </div>
              <button type="button" className="btn" onClick={() => setPreviewId(null)}>
                关闭
              </button>
            </div>

            <SimStage
              key={previewItem.id}
              asset={previewItem.files}
              mjbUrl={previewItem.mjbUrl}
              name={previewItem.name}
              single
              staticPreview
              onSnapshot={(dataUrl) => {
                if (!previewItem.thumb) {
                  setItems((prev) =>
                    prev.map((i) => (i.id === previewItem.id ? { ...i, thumb: dataUrl } : i)),
                  );
                  if (previewItem.builtin) {
                    try {
                      localStorage.setItem(`telehub_thumb_${previewItem.id}`, dataUrl);
                    } catch {
                      /* ignore */
                    }
                  } else {
                    void updateStoredAssetThumb(previewItem.id, dataUrl);
                  }
                }
              }}
              onStats={(stats) =>
                setItems((prev) =>
                  prev.map((i) =>
                    i.id === previewItem.id
                      ? {
                          ...i,
                          stats: {
                            nbody: stats.nbody,
                            njnt: stats.njnt,
                            nq: stats.nq,
                            ngeom: stats.ngeom,
                            nmesh: stats.nmesh,
                            nu: stats.nu,
                          },
                        }
                      : i,
                  ),
                )
              }
            />

            <div className="kv" style={{ gridTemplateColumns: "100px 1fr 100px 1fr" }}>
              <span>入口文件</span>
              <b className="mono" style={{ fontSize: 11 }}>
                {previewItem.entry}
              </b>
              <span>来源</span>
              <b>{previewItem.builtin ? "平台内置" : "本地上传"}</b>
              {previewItem.stats && (
                <>
                  <span>刚体 / 关节</span>
                  <b className="mono">
                    {previewItem.stats.nbody} / {previewItem.stats.njnt}
                  </b>
                  <span>几何 / 网格</span>
                  <b className="mono">
                    {previewItem.stats.ngeom} / {previewItem.stats.nmesh}
                  </b>
                </>
              )}
            </div>

            <div className="form-actions">
              {!previewItem.builtin && (
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => void onDelete(previewItem)}
                >
                  删除
                </button>
              )}
              <Link className="btn primary" href={useHref(previewItem)}>
                在遥操中使用
              </Link>
            </div>
          </div>
        </div>
      )}

      {uploadOpen && (
        <div
          className="plaza-modal-backdrop"
          onClick={() => !busy && setUploadOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <div className="plaza-modal" style={{ width: "min(520px, 100%)" }} onClick={(e) => e.stopPropagation()}>
            <div className="plaza-modal-head">
              <h2>上传仿真资产</h2>
              <button
                type="button"
                className="btn"
                disabled={!!busy}
                onClick={() => setUploadOpen(false)}
              >
                关闭
              </button>
            </div>

            {busy && <div className="asset-busy">{busy}</div>}
            {error && <div className="asset-error">{error}</div>}

            <div>
              <p className="section-label" style={{ marginTop: 0 }}>
                上传类别
              </p>
              <div className="seg" data-upload-kind>
                <button
                  type="button"
                  className={uploadKind === "robot" ? "active" : ""}
                  onClick={() => setUploadKind("robot")}
                >
                  机器人
                </button>
                <button
                  type="button"
                  className={uploadKind === "scene" ? "active" : ""}
                  onClick={() => setUploadKind("scene")}
                >
                  场景
                </button>
                <button
                  type="button"
                  className={uploadKind === "environment" ? "active" : ""}
                  onClick={() => setUploadKind("environment")}
                >
                  环境
                </button>
              </div>
            </div>

            <label
              className="asset-upload"
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const file = e.dataTransfer.files[0];
                if (file) void handleFile(file);
              }}
              style={dragging ? { borderColor: "var(--accent)", color: "var(--accent-strong)" } : undefined}
            >
              <b>上传仿真资产</b>
              {uploadKind === "robot"
                ? "机器人：本体、关节与执行器"
                : uploadKind === "scene"
                  ? "场景：地面、桌台、道具与相机"
                  : "环境：灯光、材质等叠加内容"}
              <br />
              拖入或点击选择 .xml（MJCF）或 .zip（XML + 网格）
              <input
                type="file"
                accept=".xml,.zip,.mjz,.tar.gz,.tgz"
                hidden
                disabled={!!busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleFile(file);
                  e.currentTarget.value = "";
                }}
              />
            </label>

            <div className="meta" style={{ fontSize: 11, color: "var(--muted)", lineHeight: 1.6 }}>
              资产将保存在浏览器本地 IndexedDB 中；组合时场景控制物理与渲染选项，机器人挂载到场景原点。
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
