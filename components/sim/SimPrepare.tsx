"use client";

import Link from "next/link";
import type { AssetStats } from "@/lib/sim/store";

export type PrepareAsset = {
  id: string;
  name: string;
  entry: string;
  builtin?: boolean;
  stats?: AssetStats | null;
};

export type PrepareSource = "compose" | "bundle";

function PickCard({
  asset,
  active,
  onClick,
}: {
  asset: PrepareAsset;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`pick-card${active ? " active" : ""}`}
      onClick={onClick}
    >
      <b>
        {asset.name}
        {asset.builtin && (
          <span className="tag-mini" style={{ marginLeft: 6 }}>
            内置
          </span>
        )}
      </b>
      <span className="mono">{asset.entry}</span>
      <span>
        {asset.stats
          ? `${asset.stats.nbody} 刚体 · ${asset.stats.njnt} 关节`
          : "启动时生成统计"}
      </span>
    </button>
  );
}

export default function SimPrepare({
  source,
  scenes,
  robots,
  bundles,
  sceneId,
  robotId,
  bundleId,
  onSource,
  onScene,
  onRobot,
  onBundle,
  onStart,
  error,
  busy,
}: {
  source: PrepareSource;
  scenes: PrepareAsset[];
  robots: PrepareAsset[];
  bundles: PrepareAsset[];
  sceneId: string;
  robotId: string;
  bundleId: string;
  onSource: (source: PrepareSource) => void;
  onScene: (id: string) => void;
  onRobot: (id: string) => void;
  onBundle: (id: string) => void;
  onStart: () => void;
  error?: string;
  busy?: string;
}) {
  const scene = scenes.find((a) => a.id === sceneId);
  const robot = robots.find((a) => a.id === robotId);
  const bundle = bundles.find((a) => a.id === bundleId);

  const ready =
    source === "compose" ? Boolean(scene && robot) : Boolean(bundle);

  const combined =
    source === "compose" && scene?.stats && robot?.stats
      ? {
          nbody: scene.stats.nbody + robot.stats.nbody - 1,
          njnt: scene.stats.njnt + robot.stats.njnt,
          nq: scene.stats.nq + robot.stats.nq,
          nu: scene.stats.nu + robot.stats.nu,
        }
      : null;

  return (
    <section className="panel sim-prepare">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        新建仿真会话
        <span className="sp">确认后启动 · 计时从 0 开始</span>
      </div>

      <div className="panel-body">
        {busy && (
          <div className="asset-busy" style={{ marginBottom: 12 }}>
            {busy}
          </div>
        )}
        {error && (
          <div className="asset-error" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}

        <div className="prepare-grid">
          <div>
            <p className="section-label">资产来源</p>
            <div className="seg" style={{ width: 240 }}>
              <button
                type="button"
                className={source === "compose" ? "active" : ""}
                onClick={() => onSource("compose")}
              >
                场景 + 机器人
              </button>
              <button
                type="button"
                className={source === "bundle" ? "active" : ""}
                onClick={() => onSource("bundle")}
              >
                整包资产
              </button>
            </div>

            {source === "compose" ? (
              <>
                <div className="prepare-picks">
                  <div>
                    <p className="section-label" style={{ marginTop: 14 }}>
                      场景
                    </p>
                    <div className="pick-row">
                      {scenes.map((asset) => (
                        <PickCard
                          key={asset.id}
                          asset={asset}
                          active={asset.id === sceneId}
                          onClick={() => onScene(asset.id)}
                        />
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="section-label" style={{ marginTop: 14 }}>
                      机器人
                    </p>
                    <div className="pick-row">
                      {robots.map((asset) => (
                        <PickCard
                          key={asset.id}
                          asset={asset}
                          active={asset.id === robotId}
                          onClick={() => onRobot(asset.id)}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {(scenes.length === 0 || robots.length === 0) && (
                  <p className="prepare-note">
                    还没有场景或机器人资产，先去「资产」上传并按类别保存。
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="section-label" style={{ marginTop: 14 }}>
                  整包资产
                </p>
                <div className="pick-row">
                  {bundles.map((asset) => (
                    <PickCard
                      key={asset.id}
                      asset={asset}
                      active={asset.id === bundleId}
                      onClick={() => onBundle(asset.id)}
                    />
                  ))}
                </div>
                <p className="prepare-note">
                  整包资产是场景和机器人写在同一个 MJCF 里的格式；不参与组合。
                </p>
              </>
            )}

            <p className="prepare-note">
              <Link href="/m/assets" style={{ color: "var(--accent-strong)" }}>
                上传或管理仿真资产
              </Link>
              。组合时场景控制物理与渲染选项，机器人挂载到场景原点；同名对象会阻止启动。
            </p>
          </div>

          <aside className="prepare-summary">
            <p className="section-label">会话确认</p>

            {source === "compose" ? (
              <div className="kv">
                <span>场景</span>
                <b>{scene?.name ?? "未选择"}</b>
                <span>机器人</span>
                <b>{robot?.name ?? "未选择"}</b>
                <span>组合结果</span>
                <b className="mono">
                  {combined
                    ? `${combined.nbody} 刚体 · ${combined.njnt} 关节 · ${combined.nu} 执行器`
                    : "启动时生成"}
                </b>
              </div>
            ) : (
              <div className="kv">
                <span>资产</span>
                <b>{bundle?.name ?? "未选择"}</b>
                <span>入口文件</span>
                <b className="mono" style={{ fontSize: 10.5 }}>
                  {bundle?.entry ?? "—"}
                </b>
                <span>规模</span>
                <b className="mono">
                  {bundle?.stats
                    ? `${bundle.stats.nbody} 刚体 · ${bundle.stats.njnt} 关节`
                    : "—"}
                </b>
              </div>
            )}

            <div className="kv" style={{ marginTop: 8 }}>
              <span>控制方式</span>
              <b>Xbox（LB 使能）· 键盘兜底</b>
              <span>画面</span>
              <b>第一视角 + 第三视角</b>
            </div>

            <p className="prepare-note">
              启动后创建控制会话，仿真时间从 0 开始；随时可结束会话回到此页。
            </p>

            <button
              type="button"
              className="btn primary block"
              onClick={onStart}
              disabled={!ready || Boolean(busy)}
            >
              {busy ? "启动中…" : "启动仿真会话"}
            </button>
          </aside>
        </div>
      </div>
    </section>
  );
}