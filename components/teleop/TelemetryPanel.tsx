"use client";

import { useTeleop } from "@/lib/teleop/store";

export default function TelemetryPanel() {
  const store = useTeleop();
  const s = store.state;
  const att = s?.safety.attitude;
  const attRatio = att
    ? Math.max(Math.abs(att.roll), Math.abs(att.pitch)) / Math.max(att.limit, 0.01)
    : 0;
  const attWarn = attRatio >= 0.8;
  const deg = (rad: number) => `${((rad * 180) / Math.PI).toFixed(1)}°`;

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
          <span className="mono" style={{ fontSize: 9.5, color: "#a9b4ad" }}>
            {store.hello?.backend ?? "—"}
          </span>
        </span>
      </div>
      <div className="panel-body">
        {!s ? (
          <div className="state-pill pending">
            <span className="dot" />
            等待状态回传
          </div>
        ) : (
          <div className="kv">
            <span>姿态 roll / pitch</span>
            <b className={`mono${attWarn ? " pick-warn" : ""}`}>
              {deg(s.safety.attitude.roll)} / {deg(s.safety.attitude.pitch)}
            </b>
            <span>姿态阈值</span>
            <b className="mono">±{deg(s.safety.attitude.limit)}</b>
            <span>底盘位姿 (x,y,yaw)</span>
            <b className="mono" style={{ fontSize: 10.5 }}>
              {s.base.pos[0].toFixed(2)}, {s.base.pos[1].toFixed(2)}, {deg(s.base.rpy[2])}
            </b>
            <span>电量 / 温度</span>
            <b className="mono">
              {s.robot ? `${Math.round(s.robot.battery * 100)}% · ${s.robot.tempMaxC}°C` : "—"}
            </b>
            <span>硬件急停</span>
            <b className={s.robot?.hardwareEstop ? "pick-warn" : "pick-ok"}>
              {s.robot?.hardwareEstop ? "已触发" : "正常"}
            </b>
            <span>指令频率</span>
            <b className="mono accent">{store.cmd.hz} Hz</b>
            {(s.phase || store.phase) && (
              <>
                <span>控制阶段</span>
                <b className="mono">{s.phase ?? store.phase}</b>
              </>
            )}
            {s.tele &&
              (typeof s.tele.track_err === "number" ||
                typeof s.tele.rej === "number" ||
                typeof s.tele.age_ms === "number") && (
                <>
                  <span>跟踪误差 / 拒单</span>
                  <b
                    className={`mono${
                      (typeof s.tele.track_err === "number" && s.tele.track_err > 0.25) ||
                      (typeof s.tele.rej === "number" && s.tele.rej > 0)
                        ? " pick-warn"
                        : " pick-ok"
                    }`}
                  >
                    {typeof s.tele.track_err === "number" ? `${s.tele.track_err.toFixed(3)} rad` : "—"}
                    {" · "}rej={typeof s.tele.rej === "number" ? s.tele.rej : "—"}
                    {typeof s.tele.age_ms === "number" ? ` · ${s.tele.age_ms}ms` : ""}
                  </b>
                </>
              )}
          </div>
        )}
      </div>
    </section>
  );
}
