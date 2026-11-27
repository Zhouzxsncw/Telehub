"use client";

import { useEffect, useState } from "react";
import { stationsApi } from "@/lib/api/stations";
import type { Station } from "@/lib/contract/types";
import { FEATURES } from "@/lib/features";

export type RouteChoice = "practice" | "sim" | "real";

export default function RoutePicker({
  onSelect,
}: {
  onSelect: (route: RouteChoice) => void;
}) {
  const [stations, setStations] = useState<Station[]>([]);
  const [stationErr, setStationErr] = useState(false);

  useEffect(() => {
    let cancelled = false;
    stationsApi
      .list()
      .then((list) => {
        if (!cancelled) setStations(list);
      })
      .catch(() => {
        if (!cancelled) setStationErr(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const idleCount = stations.filter((s) => s.status === "idle").length;

  return (
    <div className="route-grid">
      <button type="button" className="route-card" onClick={() => onSelect("practice")}>
        <div className="route-head">
          <span className="chip ok">
            <span className="dot" />
            随时可用
          </span>
          <span className="mono route-tag">路线 1</span>
        </div>
        <h2>人机练手（WASM）</h2>
        <p>浏览器本地 MuJoCo WASM 运动学行走 + FSM 模拟，不碰真机、不经过 B。</p>
        <div className="route-chain mono">🎮 手柄/键盘 → 浏览器 (WASM)</div>
        <div className="route-meta">
          <span>前置条件：无</span>
          <span className="accent">进入练手 →</span>
        </div>
      </button>

      <button
        type="button"
        className="route-card"
        disabled={!FEATURES.remoteSim}
        onClick={() => onSelect("sim")}
      >
        <div className="route-head">
          <span className={FEATURES.remoteSim ? "chip ok" : "chip"}>
            <span className="dot" />
            {FEATURES.remoteSim ? "B 仿真沙盒可用" : "即将开放"}
          </span>
          <span className="mono route-tag">路线 2</span>
        </div>
        <h2>云仿真（TongRobot sim）</h2>
        <p>经 A 转发到 B 执行沙盒与 headless MuJoCo，与真机同代码路径，关节状态推回渲染。</p>
        <div className="route-chain mono">🎮 → 浏览器 → A → B 沙盒 → headless MuJoCo</div>
        <div className="route-meta">
          <span>前置条件：已登录</span>
          <span className="accent">{FEATURES.remoteSim ? "进入云仿真 →" : "P1 排期"}</span>
        </div>
      </button>

      <button type="button" className="route-card" onClick={() => onSelect("real")}>
        <div className="route-head">
          <span className={idleCount > 0 ? "chip ok" : "chip warn"}>
            <span className="dot" />
            {stationErr
              ? "未连接 A 服务"
              : stations.length === 0
                ? "查询工位中…"
                : `${idleCount}/${stations.length} 工位空闲`}
          </span>
          <span className="mono route-tag">路线 3</span>
        </div>
        <h2>真机遥操（TongRobot real）</h2>
        <p>互斥占用工位（机器人 + 场景 + 全景 + 边缘），经 A→B→C 遥控 G1，双路视频回传。</p>
        <div className="route-chain mono">🎮 → 浏览器 → A → B → C (G1) · S 全景直连 A</div>
        <div className="route-meta">
          <span>前置条件：建议先完成练手</span>
          <span className="accent">选择工位 →</span>
        </div>
      </button>
    </div>
  );
}
