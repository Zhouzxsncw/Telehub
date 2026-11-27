"use client";

import { useSimSnapshot } from "@/lib/sim/useSim";

export default function TelemetryPanel({
  mode,
  active = true,
}: {
  mode: "sim" | "real";
  active?: boolean;
}) {
  const snap = useSimSnapshot();

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        遥测
        <span className="sp">
          <span style={{ fontSize: 9.5, color: "#a9b4ad" }}>
            {mode === "sim" ? "MuJoCo" : "设备回传"}
          </span>
        </span>
      </div>
      <div className="panel-body">
        {mode === "sim" ? (
          !active ? (
            <>
              <div className="kv">
                <span>状态</span>
                <b>会话未启动</b>
              </div>
              <div className="state-pill pending">
                <span className="dot" />
                选择资产后启动
              </div>
            </>
          ) : snap.ready && snap.stats ? (
            <>
              <div className="kv">
                <span>场景</span>
                <b style={{ maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {snap.assetName}
                </b>
                <span>物理步进</span>
                <b className="mono accent">{snap.fps} Hz</b>
                <span>仿真时间</span>
                <b className="mono">{snap.simTime.toFixed(1)} s</b>
                <span>关节 / 执行器</span>
                <b className="mono">
                  {snap.stats.nq} / {snap.stats.nu}
                </b>
                <span>主控制量</span>
                <b className="mono" style={{ fontSize: 10.5 }}>
                  {snap.mainTargets.length
                    ? snap.mainTargets
                        .slice(0, 4)
                        .map((v) => (Number.isFinite(v) ? v.toFixed(2) : "—"))
                        .join(" · ")
                    : "—"}
                </b>
              </div>
              <div className={snap.armed ? "state-pill" : "state-pill pending"}>
                <span className="dot" />
                {snap.armed ? "已使能 · 遥操中" : "待使能 · 按住 LB"}
                <small>deadman</small>
              </div>
            </>
          ) : (
            <>
              <div className="kv">
                <span>状态</span>
                <b>仿真加载中…</b>
              </div>
              <div className="state-pill pending">
                <span className="dot" />
                未就绪
              </div>
            </>
          )
        ) : !active ? (
          <>
            <div className="kv">
              <span>状态</span>
              <b>未就绪</b>
            </div>
            <div className="state-pill pending">
              <span className="dot" />
              选择算力与机器人后启动
            </div>
          </>
        ) : (
          <>
            <div className="kv">
              <span>底盘 vx / wz</span>
              <b className="mono accent">— · —</b>
              <span>手臂末端速度</span>
              <b className="mono accent">—</b>
              <span>夹爪 L / R</span>
              <b className="mono">— · —</b>
              <span>控制延迟</span>
              <b className="mono">—</b>
            </div>
            <div className="state-pill pending">
              <span className="dot" />
              等待真机媒体面
              <small>B 端</small>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
