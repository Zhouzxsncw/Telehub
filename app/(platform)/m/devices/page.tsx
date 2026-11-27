"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { stationsApi } from "@/lib/api/stations";
import type { Station } from "@/lib/contract/types";

export default function StationsPage() {
  const [stations, setStations] = useState<Station[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = () => {
    setLoading(true);
    setError("");
    stationsApi
      .list()
      .then((list) => setStations(list))
      .catch((err) => setError(err instanceof Error ? err.message : "无法连接到平台服务器 A"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <h1>工位</h1>
        <p>机器人 + 场景 + 全景 + 边缘节点（B）一并互斥，由平台服务器 A 调度</p>
        <div className="sp">
          <button type="button" className="btn" onClick={load}>
            刷新
          </button>
          <Link className="btn primary" href="/m/teleop">
            进入遥操
          </Link>
        </div>
      </div>

      {loading ? (
        <p className="prepare-note">正在查询工位状态…</p>
      ) : error ? (
        <p className="wallet-warn">{error}</p>
      ) : (
        <div className="route-grid">
          {stations.map((st) => (
            <div className="panel" key={st.id}>
              <div className="panel-head">
                <span className="mono">{st.id}</span>
                <span className="sp">
                  <span className={`pill ${st.status === "idle" ? "done" : "running"}`}>
                    <span className="dot" />
                    {st.status === "idle" ? "空闲" : st.status === "busy" ? "占用" : st.status}
                  </span>
                </span>
              </div>
              <div className="panel-body">
                <div className="kv">
                  <span>场景</span>
                  <b>{st.scene}</b>
                  <span>机器人</span>
                  <b>{st.robotModel}</b>
                  <span>位置</span>
                  <b>{st.location}</b>
                  <span>在线 / FSM</span>
                  <b className="mono">
                    {st.robot.online ? "在线" : "离线"} · {st.robot.fsm ?? "—"}
                  </b>
                  <span>电量</span>
                  <b className="mono">
                    {st.robot.battery != null ? `${Math.round(st.robot.battery * 100)}%` : "—"}
                  </b>
                  <span>占用人</span>
                  <b className="mono">{st.holder ?? "—"}</b>
                </div>
                <div style={{ marginTop: 12 }}>
                  <Link
                    className="btn primary block"
                    href={`/m/teleop?route=real&station=${encodeURIComponent(st.id)}`}
                  >
                    去遥操
                  </Link>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
