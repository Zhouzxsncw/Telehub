"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import SimStage from "@/components/sim/SimStage";
import { BUILTIN_ROBOT, BUILTIN_SCENE } from "@/lib/sim/builtin";
import {
  G1_ROBOT_ENTRY,
  G1_ROBOT_ID,
  G1_ROBOT_NAME,
  G1_ROBOT_STATS,
  G1_SCENE_ENTRY,
  G1_SCENE_ID,
  G1_SCENE_NAME,
  G1_SCENE_STATS,
  G1_SCENE_XML,
  loadG1RobotFiles,
} from "@/lib/sim/g1";
import { SimEngine, fileMapFromXml, type SimAssetFiles } from "@/lib/sim/engine";
import { parseSimFile } from "@/lib/sim/parse";
import {
  deleteStoredAsset,
  listStoredAssets,
  saveStoredAsset,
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
  entry: string;
  files?: SimAssetFiles;
  loadFiles?: (onProgress?: (loaded: number, total: number) => void) => Promise<SimAssetFiles>;
  kind: AssetKind;
  builtin?: boolean;
  stats?: AssetStats | null;
};

function builtinItems(): AssetItem[] {
  return [
    {
      id: BUILTIN_SCENE.id,
      name: BUILTIN_SCENE.name,
      entry: BUILTIN_SCENE.entry,
      files: fileMapFromXml(BUILTIN_SCENE.xml, BUILTIN_SCENE.entry),
      kind: "scene",
      builtin: true,
      stats: BUILTIN_SCENE.stats,
    },
    {
      id: BUILTIN_ROBOT.id,
      name: BUILTIN_ROBOT.name,
      entry: BUILTIN_ROBOT.entry,
      files: fileMapFromXml(BUILTIN_ROBOT.xml, BUILTIN_ROBOT.entry),
      kind: "robot",
      builtin: true,
      stats: BUILTIN_ROBOT.stats,
    },
    {
      id: G1_SCENE_ID,
      name: G1_SCENE_NAME,
      entry: G1_SCENE_ENTRY,
      files: fileMapFromXml(G1_SCENE_XML, G1_SCENE_ENTRY),
      kind: "scene",
      builtin: true,
      stats: G1_SCENE_STATS,
    },
    {
      id: G1_ROBOT_ID,
      name: G1_ROBOT_NAME,
      entry: G1_ROBOT_ENTRY,
      kind: "robot",
      builtin: true,
      stats: G1_ROBOT_STATS,
      loadFiles: loadG1RobotFiles,
    },
  ];
}

function newId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `asset_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export default function AssetsPage() {
  const [items, setItems] = useState<AssetItem[]>(builtinItems);
  const [tab, setTab] = useState<"all" | AssetKind>("all");
  const [selectedId, setSelectedId] = useState(BUILTIN_SCENE.id);
  const [uploadKind, setUploadKind] = useState<AssetKind>("robot");
  const [busy, setBusy] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewProgress, setPreviewProgress] = useState("");
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listStoredAssets()
      .then((rows) => {
        if (cancelled) return;
        setItems((prev) => [
          ...prev,
          ...rows.map((row) => ({
            id: row.id,
            name: row.name,
            entry: row.entry,
            files: { entry: row.entry, files: row.files },
            kind: row.kind ?? "bundle",
            stats: row.stats,
          })),
        ]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const item = items.find((i) => i.id === selectedId);
    if (!item || item.files || !item.loadFiles) return;
    let cancelled = false;
    setPreviewBusy(true);
    setPreviewProgress("");
    item
      .loadFiles((loaded, total) => {
        setPreviewProgress(`加载 G1 资产 ${loaded}/${total}…`);
      })
      .then((files) => {
        if (!cancelled) {
          setItems((prev) =>
            prev.map((i) => (i.id === item.id ? { ...i, files } : i)),
          );
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewBusy(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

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
            entry: parsed.entry,
            files: parsed,
            kind: uploadKind,
            stats: assetStats,
          },
          ...prev,
        ]);
        setSelectedId(id);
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
    setSelectedId(BUILTIN_SCENE.id);
  };

  const filtered = tab === "all" ? items : items.filter((i) => i.kind === tab);
  const selected = items.find((i) => i.id === selectedId) ?? filtered[0];

  const switchTab = (key: "all" | AssetKind) => {
    setTab(key);
    const next = key === "all" ? items : items.filter((i) => i.kind === key);
    if (!next.some((i) => i.id === selectedId) && next[0]) {
      setSelectedId(next[0].id);
    }
  };

  const countOf = (key: "all" | AssetKind) =>
    key === "all" ? items.length : items.filter((i) => i.kind === key).length;

  const useHref = (item: AssetItem) => {
    if (item.kind === "scene") return `/m/teleop?scene=${item.id}`;
    if (item.kind === "robot") return `/m/teleop?robot=${item.id}`;
    if (item.kind === "bundle") return `/m/teleop?bundle=${item.id}`;
    return "/m/teleop";
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>资产</h1>
        <p>场景与机器人分开管理，遥操时组合；整包资产按旧格式直接运行</p>
        <div className="sp">
          <span className="chip">本地存储 · IndexedDB</span>
          <Link className="btn" href="/m/teleop">
            打开遥操
          </Link>
        </div>
      </div>

      <div className="filters" style={{ marginBottom: 12 }}>
        {TABS.map((t) => (
          <button
            key={t.key}
            className={tab === t.key ? "active" : ""}
            onClick={() => switchTab(t.key)}
          >
            {t.label}
            <span className="count">{countOf(t.key)}</span>
          </button>
        ))}
      </div>

      {busy && <div className="asset-busy" style={{ marginBottom: 12 }}>{busy}</div>}
      {error && (
        <div className="asset-error" style={{ marginBottom: 12 }}>
          {error}
        </div>
      )}

      <div className="asset-grid">
        <div className="asset-list">
          {filtered.map((item) => (
            <div
              key={item.id}
              className={`asset-item${item.id === selectedId ? " active" : ""}`}
              onClick={() => setSelectedId(item.id)}
            >
              <div className="row">
                <span className="name">{item.name}</span>
                <span style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
                  <span className="tag-mini">{KIND_LABEL[item.kind]}</span>
                  {item.builtin && <span className="tag-mini">内置</span>}
                </span>
              </div>
              <div className="meta mono">{item.entry}</div>
              <div className="stat">
                {item.stats ? (
                  <>
                    <span>{item.stats.nbody} bodies</span>
                    <span>{item.stats.njnt} joints</span>
                    <span>{item.stats.nmesh} meshes</span>
                  </>
                ) : (
                  <span>预览后加载统计</span>
                )}
              </div>
            </div>
          ))}

          <p className="section-label" style={{ marginTop: 4 }}>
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
              accept=".xml,.zip"
              hidden
              disabled={!!busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
                e.currentTarget.value = "";
              }}
            />
          </label>

          <div className="meta" style={{ fontSize: 10, color: "var(--muted)", lineHeight: 1.7 }}>
            组合时场景控制物理与渲染选项，机器人挂载到场景原点；同名对象会阻止启动。
            环境资产目前支持预览，叠加使用待后续。
          </div>
        </div>

        <div className="asset-detail">
          {!selected.files ? (
            <section className="panel">
              <div className="panel-head">资产预览</div>
              <div
                className="panel-body"
                style={{
                  minHeight: 240,
                  display: "grid",
                  placeItems: "center",
                  color: "var(--muted)",
                  fontSize: 12,
                }}
              >
                {previewBusy
                  ? previewProgress || "加载 G1 资产（约 35MB，首次较慢）…"
                  : "选择资产以预览"}
              </div>
            </section>
          ) : (
          <SimStage
            key={selected.id}
            asset={selected.files}
            name={selected.name}
            single
            staticPreview
            onStats={(stats) =>
              setItems((prev) =>
                prev.map((i) =>
                  i.id === selected.id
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
          )}

          <section className="panel">
            <div className="panel-head">资产信息</div>
            <div className="panel-body">
              <div className="kv">
                <span>名称</span>
                <b>{selected.name}</b>
                <span>类别</span>
                <b>{KIND_LABEL[selected.kind]}</b>
                <span>入口文件</span>
                <b className="mono" style={{ fontSize: 10.5 }}>
                  {selected.entry}
                </b>
                <span>来源</span>
                <b>{selected.builtin ? "平台内置" : "本地上传"}</b>
                {selected.stats && (
                  <>
                    <span>刚体 / 关节</span>
                    <b className="mono">
                      {selected.stats.nbody} / {selected.stats.njnt}
                    </b>
                    <span>几何 / 网格</span>
                    <b className="mono">
                      {selected.stats.ngeom} / {selected.stats.nmesh}
                    </b>
                    <span>执行器</span>
                    <b className="mono">{selected.stats.nu}</b>
                  </>
                )}
              </div>
            </div>
            <div className="form-actions">
              {!selected.builtin && (
                <button className="btn danger" onClick={() => void onDelete(selected)}>
                  删除
                </button>
              )}
              <Link className="btn primary" href={useHref(selected)}>
                {selected.kind === "environment" ? "打开遥操" : "在遥操中使用"}
              </Link>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}