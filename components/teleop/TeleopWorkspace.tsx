"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Role } from "@/lib/contract/types";
import { teleop, useTeleop } from "@/lib/teleop/store";
import RemoteRoute from "./RemoteRoute";
import RoutePicker, { type RouteChoice } from "./RoutePicker";

const ROUTE_TITLES: Record<RouteChoice, string> = {
  sim: "云仿真 · B 端 headless MuJoCo（经 A 中继，支持 SONIC / VLA 验证）",
  real: "真机评测与遥操 · Unitree G1 + Dex3-1（经 A→B→C）",
};

export default function TeleopWorkspace({ role = "operator" }: { role?: Role }) {
  const store = useTeleop();
  const [route, setRoute] = useState<RouteChoice | null>(null);
  const [initialStation, setInitialStation] = useState<string | undefined>(undefined);
  const [initialPolicyId, setInitialPolicyId] = useState<number | undefined>(undefined);
  const [initialSessionId, setInitialSessionId] = useState<string | undefined>(undefined);
  const [initialDevRevisionId, setInitialDevRevisionId] = useState<string | undefined>(undefined);
  const readOnly = role === "viewer";

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const r = params.get("route");
    const st = params.get("station") || undefined;
    const polRaw = params.get("policy");
    const polNum = polRaw ? Number(polRaw) : NaN;
    const sess = params.get("session") || undefined;
    const devRev = params.get("dev_rev") || undefined;
    if (st) setInitialStation(st);
    if (Number.isFinite(polNum) && polNum > 0) setInitialPolicyId(polNum);
    if (sess) setInitialSessionId(sess);
    if (devRev) setInitialDevRevisionId(devRev);
    if (r === "sim" || r === "real") {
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
        <h1>云端实验室 (Workspace)</h1>
        {route && <p>{ROUTE_TITLES[route]}</p>}
        <div className="sp">
          {route && (
            <button type="button" className="btn" onClick={() => chooseRoute(null)}>
              切换模式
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
      ) : (
        <RemoteRoute
          key={`${route}-${initialStation ?? ""}-${initialPolicyId ?? ""}-${initialDevRevisionId ?? ""}-${initialSessionId ?? ""}`}
          backend={route}
          initialStationId={initialStation}
          initialPolicyId={initialPolicyId}
          initialSessionId={initialSessionId}
          initialDevRevisionId={initialDevRevisionId}
          readOnly={readOnly}
          onSwitchRoute={(next, sid) => {
            if (sid) setInitialStation(sid);
            if (next === "sim" || next === "real") {
              setInitialSessionId(undefined);
              chooseRoute(next);
            }
          }}
          onBack={() => chooseRoute(null)}
        />
      )}
    </div>
  );
}
