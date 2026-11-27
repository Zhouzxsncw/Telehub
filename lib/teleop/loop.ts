import type { LocoFsm } from "@/lib/contract/types";
import type { IntentReader } from "@/lib/input/intent";
import { inputSampler } from "@/lib/input/sampler";
import { triggerEstop } from "./estop";
import { teleop } from "./store";
import type { Transport } from "./transport/types";

const ZERO_CMD = { deadman: false, loco: { vx: 0, vy: 0, wz: 0 }, speedLevel: 1 as const };

export function startCmdLoop(transport: Transport, reader: IntentReader): () => void {
  inputSampler.start();
  teleop.setReader(reader);

  let paused = typeof document !== "undefined" ? document.hidden : false;
  let sentCount = 0;
  let hzWindowStart = performance.now();
  let lastIntentPublish = 0;

  const sendZeroBurst = (times: number) => {
    for (let i = 0; i < times; i++) {
      const seq = transport.sendCmd({ ...ZERO_CMD, speedLevel: reader.getSpeedLevel() });
      if (seq > 0) teleop.recordCmdSent(seq);
    }
  };

  const onVisibility = () => {
    if (document.hidden) {
      paused = true;
      teleop.requireReArm(true);
      sendZeroBurst(3);
      teleop.set({
        intent: {
          deadman: false,
          loco: { vx: 0, vy: 0, wz: 0 },
          speedLevel: reader.getSpeedLevel(),
          events: [],
          source: "none",
        },
        cmd: { ...teleop.get().cmd, hz: 0 },
      });
      teleop.log("warn", "browser", "页面切至后台，已补发零速并暂停发送");
    } else {
      paused = false;
      hzWindowStart = performance.now();
      sentCount = 0;
    }
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
  }

  const timer = setInterval(() => {
    if (paused) return;

    const now = performance.now();
    const snapshot = inputSampler.getSnapshot();
    const rawIntent = reader.read(snapshot, now);
    const s = teleop.get();

    // Dispatch edge events regardless of deadman
    for (const ev of rawIntent.events) {
      if (ev === "estop") {
        void triggerEstop(rawIntent.source === "gamepad" ? "gamepad" : "keyboard");
      } else if (ev === "release") {
        transport.releaseControl();
      } else if (ev === "fsmDamp" || ev === "fsmStand" || ev === "fsmWalk") {
        const target: LocoFsm =
          ev === "fsmDamp" ? "damp" : ev === "fsmStand" ? "stand" : "walk";
        void transport.requestFsm(target).then((ack) => {
          if (!ack.ok) {
            teleop.log("warn", "A", `FSM 切换失败 (${target})：${ack.message ?? ack.code ?? "不允许"}`);
          }
        });
      }
    }

    // Re-arm gating: user must release deadman first after estop/reconnect/hide
    if (teleop.isReArmRequired()) {
      if (!rawIntent.deadman) {
        teleop.requireReArm(false);
      }
    }

    const canControl =
      (s.session.state === "active" || s.session.state === "ready") &&
      s.estop.state === "normal" &&
      s.control.you &&
      !teleop.isReArmRequired();

    const effectiveDeadman = canControl && rawIntent.deadman;
    const payload = effectiveDeadman
      ? {
          deadman: true,
          loco: rawIntent.loco,
          speedLevel: rawIntent.speedLevel,
        }
      : {
          deadman: false,
          loco: { vx: 0, vy: 0, wz: 0 },
          speedLevel: rawIntent.speedLevel,
        };

    const seq = transport.sendCmd(payload);
    if (seq > 0) teleop.recordCmdSent(seq, now);
    sentCount += 1;

    // Promote ready <-> active locally for practice; remote server drives session.state too
    if (transport.backend === "wasm" && s.estop.state === "normal") {
      if (effectiveDeadman && s.session.state === "ready") {
        teleop.set({ session: { ...s.session, state: "active", since: Date.now() } });
      } else if (!effectiveDeadman && s.session.state === "active") {
        teleop.set({ session: { ...s.session, state: "ready", since: Date.now() } });
      }
    }

    const elapsed = now - hzWindowStart;
    if (elapsed >= 500) {
      const hz = Math.round((sentCount * 1000) / elapsed);
      sentCount = 0;
      hzWindowStart = now;
      teleop.set({
        intent: { ...rawIntent, deadman: effectiveDeadman, loco: payload.loco },
        cmd: { ...teleop.get().cmd, hz, lastSeq: seq },
      });
      lastIntentPublish = now;
    } else if (now - lastIntentPublish >= 50) {
      lastIntentPublish = now;
      teleop.set({
        intent: { ...rawIntent, deadman: effectiveDeadman, loco: payload.loco },
        cmd: { ...teleop.get().cmd, lastSeq: seq },
      });
    }
  }, 20);

  return () => {
    clearInterval(timer);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibility);
    }
    sendZeroBurst(1);
    teleop.setReader(null);
    inputSampler.stop();
  };
}
