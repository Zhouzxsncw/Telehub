"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import WalletWidget from "@/components/wallet/WalletWidget";
import { FEATURES } from "@/lib/features";
import { moduleForPath } from "@/lib/modules";
import EstopButton from "./EstopButton";

export default function TopBar({
  user,
}: {
  user: { name: string; initials: string; role?: string };
}) {
  const pathname = usePathname();
  const mod = moduleForPath(pathname);
  const modeBadge =
    mod?.id === "sandbox"
      ? "本地 WASM 沙盒"
      : mod?.id === "workspace"
        ? "云端实验室"
        : mod?.id === "stations"
          ? "工位调度台"
          : mod?.id === "guide"
            ? "使用指南 & 契约"
            : "平台控制台";
  const runId = pathname.startsWith("/m/tasks/run_") ? pathname.split("/").pop() : null;
  const envName = process.env.NEXT_PUBLIC_ENV_NAME || "dev";
  const isMock = process.env.NEXT_PUBLIC_MOCK === "1";

  return (
    <header className="topbar">
      <Link className="brand" href="/m/workspace">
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
        {envName}
      </span>

      <span className="chip">{modeBadge}</span>

      <div className="top-right">
        {isMock && <span className="demo-tag">MOCK</span>}
        {FEATURES.billing && <WalletWidget />}
        {user.role && (
          <span className="mono" style={{ fontSize: 10.5, color: "var(--muted)" }}>
            {user.role}
          </span>
        )}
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
