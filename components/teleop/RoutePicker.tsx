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
        <div className="route-meta">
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
        <div className="route-meta">
          <span className="accent">选择物理工位 →</span>
        </div>
      </button>
    </div>
  );
}
