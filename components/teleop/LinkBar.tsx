"use client";

import type { LinkHealth } from "@/lib/contract/types";
import { useInput } from "@/lib/input/useInput";
import { useTeleop } from "@/lib/teleop/store";

function healthClass(h: LinkHealth, warnMs?: number, rttMs?: number | null): string {
  if (h === "down") return "down";
  if (h === "degraded") return "warn";
  if (warnMs && rttMs != null && rttMs > warnMs) return "warn";
  if (h === "ok") return "ok";
  return "";
}

export default function LinkBar() {
  const store = useTeleop();
  const { snapshot } = useInput();
  const padConnected = !!snapshot.pad?.connected;
  const backend = store.hello?.backend ?? (store.route === "practice" ? "wasm" : store.route);

  const baRtt = store.links.browser_a.rttMs;
  const abRtt = store.state?.links.a_b?.rttMs;
  const bcRtt = store.state?.links.b_c?.rttMs;
  const fsm = store.state?.loco.fsm ?? "—";

  if (backend === "wasm") {
    return (
      <div className="linkbar">
        <span className="link-node">
          <span className={`dot ${padConnected ? "ok" : ""}`} />
          {padConnected ? "手柄" : "键盘"}
        </span>
        <span className="link-seg ok" title="浏览器本地控制环（无网络延迟）">
          ── 本地 ──
        </span>
        <span className="link-node">
          <span className="dot ok" />
          浏览器 (MuJoCo WASM)
        </span>
        <span className="sp" />
        <span className="chip">
          FSM <b className="mono">{fsm}</b>
        </span>
        <span className="chip">
          <b className="mono">{store.cmd.hz}</b> Hz
        </span>
      </div>
    );
  }

  return (
    <div className="linkbar">
      <span className="link-node">
        <span className={`dot ${padConnected ? "ok" : ""}`} />
        {padConnected ? "手柄" : "键盘"}
      </span>
      <span className="link-seg ok">─</span>
      <span className="link-node">浏览器</span>

      <span
        className={`link-seg ${healthClass(store.links.browser_a.health, 150, baRtt)}`}
        title="浏览器 ↔ A（WSS）：检测方 A/B，建议超时 200ms 无 cmd → 零速"
      >
        ── {baRtt != null ? `${baRtt}ms` : "—"} ──
      </span>
      <span className="link-node">A</span>

      <span
        className={`link-seg ${healthClass(store.links.a_b)}`}
        title="A ↔ B（集群内有线）：检测方 B，建议超时 300ms → 安全停"
      >
        ── {abRtt != null ? `${abRtt.toFixed(1)}ms` : "—"} ──
      </span>
      <span className="link-node">B</span>

      {backend === "real" && (
        <>
          <span
            className={`link-seg ${healthClass(store.links.b_c, 20, bcRtt)}`}
            title="B ↔ C（ZMQ WiFi ≤20ms）：检测方 C，建议超时 200ms → 安全站住/阻尼"
          >
            ── {bcRtt != null ? `${bcRtt.toFixed(1)}ms` : "—"} ──
          </span>
          <span className="link-node">C (G1)</span>
        </>
      )}

      <span className="sp" />
      <span className="chip">
        FSM <b className="mono">{fsm}</b>
      </span>
      <span className="chip">
        控制 <b className="mono">{store.cmd.latencyMs != null ? `${store.cmd.latencyMs}ms` : "—"}</b>
      </span>
    </div>
  );
}
