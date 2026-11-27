"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { moduleForPath } from "@/lib/modules";
import EstopButton from "./EstopButton";
import WalletWidget from "@/components/wallet/WalletWidget";
import { FEATURES } from "@/lib/features";

export default function TopBar({
  user,
}: {
  user: { name: string; initials: string };
}) {
  const pathname = usePathname();
  const mod = moduleForPath(pathname);
  const isTeleop = mod?.id === "teleop";
  const runId = pathname.startsWith("/m/tasks/run_") ? pathname.split("/").pop() : null;

  return (
    <header className="topbar">
      <Link className="brand" href="/m/teleop">
        <span className="brand-mark">T</span>
        <span className="brand-name">TeleHub</span>
      </Link>

      <div className="crumb">
        <span className="sep">/</span>
        <b>{mod?.label ?? "平台"}</b>
        {runId && (
          <>
            <span className="sep">/</span>
            <span className="mono" style={{ fontSize: 11 }}>
              {runId}
            </span>
          </>
        )}
      </div>

      <span className="device-chip">
        <span className="dot live" style={{ color: "var(--ok)" }} />
        演示环境
      </span>

      <span className="chip">
        {isTeleop ? "遥操工作区" : "演示会话"}
      </span>

      <div className="top-right">
        <span className="demo-tag">演示数据</span>
        {FEATURES.billing && <WalletWidget />}
        <span className="mono" style={{ fontSize: 10.5, color: "var(--muted)" }}>
          local
        </span>
        <span className="avatar" title={user.name}>
          {user.initials}
        </span>
        <a className="icon-btn" href="/api/logout" title="退出登录">
          <svg viewBox="0 0 24 24" width="14" height="14">
            <path
              d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3M10 17l-5-5 5-5M5 12h11"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </a>
        <EstopButton />
      </div>
    </header>
  );
}
