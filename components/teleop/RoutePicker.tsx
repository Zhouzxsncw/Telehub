"use client";

import { useEffect, useState } from "react";
import { stationsApi } from "@/lib/api/stations";
import type { SimPoolSummary, Station } from "@/lib/contract/types";
import { FEATURES } from "@/lib/features";

export type RouteChoice = "sim" | "real";

export default function RoutePicker({
  onSelect,
}: {
  onSelect: (route: RouteChoice) => void;
}) {
  const [stations, setStations] = useState<Station[]>([]);
  const [simPool, setSimPool] = useState<SimPoolSummary | null>(null);
  const [stationErr, setStationErr] = useState(false);

  useEffect(() => {
    let cancelled = false;
    stationsApi
      .listWithPool()
      .then(({ items, simPool: pool }) => {
        if (!cancelled) {
          setStations(items);
          setSimPool(pool);
        }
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
      <button
        type="button"
        className="route-card"
        disabled={!FEATURES.remoteSim}
        onClick={() => onSelect("sim")}
      >
        <div className="route-head">
          <span className={FEATURES.remoteSim ? "chip ok" : "chip"}>
            <span className="dot" />
            {simPool
              ? `轻量 ${simPool.light_active}/${simPool.light_max} · 重型 ${simPool.heavy_active}/${simPool.heavy_max}`
              : FEATURES.remoteSim
                ? "多用户并发池可用"
                : "即将开放"}
          </span>
          <span className="mono route-tag">云端仿真池</span>
        </div>
        <h2>云仿真（遥操 / 策略验签）</h2>
        <p>多用户按显存配额并发运行，不占用物理真机工位锁；经 A 转发至 B 端 4090 执行 headless MuJoCo 与 SONIC/VLA。</p>
        <div className="route-chain mono">🎮 手柄/键盘 → 浏览器 → A → B (4090 headless MuJoCo)</div>
        <div className="route-meta">
          <span>不与真机抢锁 · 通过后持久化解锁真机</span>
          <span className="accent">{FEATURES.remoteSim ? "进入云仿真 →" : "排期中"}</span>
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
          <span className="mono route-tag">真机工位池</span>
        </div>
        <h2>真机遥操与评测（Unitree G1）</h2>
        <p>1:1 排他绑定物理工位（机器人 + 场景 + L515 全景 + 边缘节点 B），经 A→B→C 实机测试。</p>
        <div className="route-chain mono">🎮 → 浏览器 → A → B → C (G1 Orin) · 全景直连 A</div>
        <div className="route-meta">
          <span>前置条件：通过云仿真 Sim-First 验签</span>
          <span className="accent">选择物理工位 →</span>
        </div>
      </button>
    </div>
  );
}
