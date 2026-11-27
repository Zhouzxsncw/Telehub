"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Role } from "@/lib/contract/types";
import { teleop, useTeleop } from "@/lib/teleop/store";
import PracticeRoute from "./PracticeRoute";
import RemoteRoute from "./RemoteRoute";
import RoutePicker, { type RouteChoice } from "./RoutePicker";

const ROUTE_TITLES: Record<RouteChoice, string> = {
  practice: "人机练手 · MuJoCo WASM（浏览器本地）",
  sim: "云仿真 · B headless MuJoCo（经 A 中继）",
  real: "真机遥操 · Unitree G1（经 A→B→C）",
};

export default function TeleopWorkspace({ role = "operator" }: { role?: Role }) {
  const store = useTeleop();
  const [route, setRoute] = useState<RouteChoice | null>(null);
  const [initialStation, setInitialStation] = useState<string | undefined>(undefined);
  const readOnly = role === "viewer";

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const r = params.get("route");
    const st = params.get("station") || undefined;
    if (st) setInitialStation(st);
    if (r === "practice" || r === "sim" || r === "real") {
      setRoute(r);
    }
  }, []);

  const chooseRoute = (next: RouteChoice | null) => {
    teleop.reset();
    setRoute(next);
  };

  const sessionBadge = store.session.id ? `会话 ${store.session.id}` : "未创建会话";
  const stateChipClass =
    store.session.state === "active" || store.session.state === "ready"
      ? "chip ok"
      : store.session.state === "estopped" || store.session.state === "failed"
        ? "chip warn"
        : "chip";

  return (
    <div className="page page-fill">
      <div className="page-head">
        <h1>遥操</h1>
        <p>{route ? ROUTE_TITLES[route] : "选择遥操路线：练手 / 云仿真 / 真机（全部 loco-only）"}</p>
        <div className="sp">
          {route && (
            <button type="button" className="btn" onClick={() => chooseRoute(null)}>
              切换路线
            </button>
          )}
          <Link className="btn" href="/dev/gamepad">
            手柄调试
          </Link>
          <span className="chip">
            <span className="dot" style={{ color: "var(--muted)" }} />
            {sessionBadge}
          </span>
          <span className={stateChipClass}>
            <span className="dot" />
            {store.session.state}
          </span>
        </div>
      </div>

      {!route ? (
        <RoutePicker onSelect={chooseRoute} />
      ) : route === "practice" ? (
        <PracticeRoute readOnly={readOnly} onBack={() => chooseRoute(null)} />
      ) : (
        <RemoteRoute
          backend={route}
          initialStationId={initialStation}
          readOnly={readOnly}
          onBack={() => chooseRoute(null)}
        />
      )}
    </div>
  );
}
