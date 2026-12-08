import { ERROR_TEXT, type ErrorCode } from "@/lib/contract/codes";
import type { EstopMsg } from "@/lib/contract/types";
import { teleop } from "./store";

type RestEstopFallback = (sessionId: string) => Promise<{
  hops?: { a: boolean; b: boolean; c?: boolean };
  latched?: boolean;
}>;

let restFallback: RestEstopFallback | null = null;
let reconnectHandler: (() => Promise<boolean>) | null = null;

export function registerEstopFallback(fn: RestEstopFallback) {
  restFallback = fn;
}

export function registerEstopReconnect(fn: (() => Promise<boolean>) | null) {
  reconnectHandler = fn;
}

export async function triggerEstop(source: EstopMsg["payload"]["source"]): Promise<void> {
  const prev = teleop.get();
  if (prev.estop.state === "latched" || prev.estop.state === "sending") return;

  teleop.requireReArm(true);
  teleop.set({
    estop: { state: "sending", at: Date.now() },
    stats: { ...prev.stats, estopCount: prev.stats.estopCount + 1 },
  });
  teleop.log("error", "browser", `触发急停 (${source})`);

  const transport = teleop.getTransport();
  if (!transport) {
    teleop.set({
      estop: { state: "latched", hops: { a: true, b: true }, at: Date.now() },
    });
    return;
  }

  try {
    const ack = await Promise.race([
      transport.estop(source),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("ESTOP_WS_TIMEOUT")), 300),
      ),
    ]);
    teleop.set({
      estop: { state: ack.latched ? "latched" : "normal", hops: ack.hops, at: Date.now() },
      session: { ...teleop.get().session, state: "estopped", since: Date.now() },
    });
  } catch {
    const sid = teleop.get().session.id;
    if (sid && transport.backend !== "wasm" && restFallback) {
      teleop.log("warn", "browser", "WS 急停超时，走 REST 兜底");
      try {
        const res = await restFallback(sid);
        teleop.set({
          estop: {
            state: "latched",
            hops: res.hops ?? { a: true, b: false },
            at: Date.now(),
          },
          session: { ...teleop.get().session, state: "estopped", since: Date.now() },
        });
        return;
      } catch (err) {
        teleop.log("error", "browser", `REST 急停兜底失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    teleop.set({
      estop: {
        state: "latched",
        hops: { a: false, b: false, c: transport.backend === "real" ? false : undefined },
        at: Date.now(),
      },
      session: { ...teleop.get().session, state: "estopped", since: Date.now() },
    });
  }
}

export async function resetEstop(): Promise<boolean> {
  const cur = teleop.get();
  if (cur.estop.state === "hardware_tripped") {
    teleop.set({
      estop: { ...cur.estop, resetError: "硬件急停已拍下，请先在现场解除硬件急停" },
    });
    return false;
  }

  teleop.set({ estop: { ...cur.estop, state: "resetting", resetError: undefined } });
  const transport = teleop.getTransport();
  if (!transport) {
    teleop.set({ estop: { state: "normal" } });
    return true;
  }

  try {
    // 云仿真（sim）：B 端 estop 锁存必须通过「释放旧租约 + 新 session_id 重连」自动解锁并恢复可操作
    if (transport.backend === "sim") {
      if (reconnectHandler) {
        const ok = await reconnectHandler();
        if (ok) {
          teleop.requireReArm(true);
          teleop.log("info", "A", "仿真急停已复位，正在用新 session_id 重新拉起仿真策略…");
          return true;
        }
      }
      teleop.set({
        estop: { ...teleop.get().estop, state: "latched", resetError: "重连仿真会话失败，请点下方退出后重试" },
      });
      return false;
    }

    // 真机（real）：先尝试发送 reset_estop，成功后再用新 session_id 重连
    if (transport.backend === "real") {
      const ack = await transport.resetEstop();
      if (ack.ok && reconnectHandler) {
        const ok = await reconnectHandler();
        if (ok) {
          teleop.requireReArm(true);
          teleop.log("info", "A", "真机急停已复位并重新建连，请等待 wait_confirm 现场确认");
          return true;
        }
      }
      const reason =
        (ack.code && ERROR_TEXT[ack.code as ErrorCode]) || ack.code || "真机急停复位失败";
      teleop.set({
        estop: { ...teleop.get().estop, state: "latched", resetError: reason },
      });
      teleop.log("error", "A", `真机急停复位失败：${reason}`);
      return false;
    }

    const ack = await transport.resetEstop();
    if (ack.ok) {
      teleop.requireReArm(true);
      teleop.set({
        estop: { state: "normal" },
        session: { ...teleop.get().session, state: "ready", since: Date.now() },
      });
      teleop.log("info", "A", "急停已复位，请重新按住 deadman 使能");
      return true;
    }
    const reason =
      (ack.code && ERROR_TEXT[ack.code as ErrorCode]) || ack.code || "服务端拒绝复位";
    teleop.set({
      estop: { ...teleop.get().estop, state: "latched", resetError: reason },
    });
    teleop.log("error", "A", `急停复位失败：${reason}`);
    return false;
  } catch (err) {
    const reason = err instanceof Error ? err.message : "急停复位超时";
    teleop.set({
      estop: { ...teleop.get().estop, state: "latched", resetError: reason },
    });
    teleop.log("error", "browser", `急停复位异常：${reason}`);
    return false;
  }
}
