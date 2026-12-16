import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const host = process.env.WATCHDOG_B_HOST?.trim() || "192.168.50.248";
  const port = process.env.WATCHDOG_B_PORT?.trim() || "5561";
  const checkedAt = Date.now();
  try {
    const response = await fetch(`http://${host}:${port}/health`, {
      cache: "no-store", signal: AbortSignal.timeout(1000),
    });
    const data = await response.json();
    if (![200, 503].includes(response.status) || typeof data.healthy !== "boolean" ||
        typeof data.triggered !== "boolean" || typeof data.estop !== "boolean") {
      throw new Error("B 返回的 watchdog 状态格式无效");
    }
    return NextResponse.json({ reachable: true, checkedAt, ...{
      healthy: data.healthy, triggered: data.triggered, estop: data.estop,
      aHeartbeatAgeMs: data.a_heartbeat_age_ms,
    } }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ reachable: false, checkedAt,
      error: "B watchdog 不可达或响应无效" },
      { headers: { "Cache-Control": "no-store" } });
  }
}
