import type { LocoFsm, SonicTeleopPayload } from "@/lib/contract/types";
import type { IntentReader } from "@/lib/input/intent";
import { inputSampler } from "@/lib/input/sampler";
import { triggerEstop } from "./estop";
import { teleop } from "./store";
import type { Transport } from "./transport/types";

function makeStandPayload(
  facing: [number, number, number],
  speedLevel: 0 | 1 | 2,
): SonicTeleopPayload {
  return {
    deadman: false,
    mode: 0,
    movement: [0, 0, 0],
    facing,
    speed: 0,
    height: -1,
    speedLevel,
    loco: { vx: 0, vy: 0, wz: 0 },
  };
}

/**
 * v1.2 §6.2 控制循环：
 * - 10 Hz 发送 SONIC teleop 指令
 * - 监听 blur / visibilitychange / gamepaddisconnected 立即补零站立
 * - 上肢 motion 回放期间互锁行走输出
 */
export function startCmdLoop(transport: Transport, reader: IntentReader): () => void {
  inputSampler.start();
  teleop.setReader(reader);

  let paused = typeof document !== "undefined" ? document.hidden : false;
  let sentCount = 0;
  let hzWindowStart = performance.now();
  let lastFacing: [number, number, number] = [1, 0, 0];
  let lastArmActive = false;

  const sendZeroBurst = (times: number) => {
    const p = makeStandPayload(lastFacing, reader.getSpeedLevel());
    for (let i = 0; i < times; i++) {
      const seq = transport.sendCmd(p);
      if (seq > 0) teleop.recordCmdSent(seq);
    }
  };

  const emergencyZero = (reason: string) => {
    teleop.requireReArm(true);
    sendZeroBurst(2);
    teleop.set({
      intent: {
        deadman: false,
        mode: 0,
        movement: [0, 0, 0],
        facing: lastFacing,
        facingYaw: 0,
        speed: 0,
        loco: { vx: 0, vy: 0, wz: 0 },
        arm: { upDown: 0, leftRight: 0 },
        speedLevel: reader.getSpeedLevel(),
        events: [],
        source: "none",
      },
    });
    teleop.log("warn", "browser", `${reason}，已立即发送回零站立指令`);
  };

  const onVisibility = () => {
    if (document.hidden) {
      paused = true;
      emergencyZero("页面切至后台");
      teleop.set({ cmd: { ...teleop.get().cmd, hz: 0 } });
    } else {
      paused = false;
      hzWindowStart = performance.now();
      sentCount = 0;
    }
  };

  const onBlur = () => emergencyZero("窗口失焦");
  const onPadDisconnect = () => emergencyZero("手柄断开连接");

  if (typeof window !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("gamepaddisconnected", onPadDisconnect);
  }

  const timer = setInterval(() => {
    if (paused) return;

    const now = performance.now();
    const snapshot = inputSampler.getSnapshot();
    const rawIntent = reader.read(snapshot, now);
    lastFacing = rawIntent.facing;
    const s = teleop.get();

    for (const ev of rawIntent.events) {
      if (ev === "estop") {
        void triggerEstop(rawIntent.source === "gamepad" ? "gamepad" : "keyboard");
      } else if (ev === "softPause") {
        if (s.motion.active) {
          transport.sendMotion("cancel", s.motion.clipId ?? "kit_wave_gentle", { blend_sec: 0.5 });
        }
        sendZeroBurst(1);
        teleop.log("info", "browser", "触发软暂停（B / Backspace → 回 IDLE 稳站）");
      } else if (ev === "rampConfirm") {
        if (s.waitConfirm && transport.rampConfirm) {
          transport.rampConfirm();
          teleop.log("info", "browser", "已通过 Start / Enter 确认进入 RL（ramp_confirm）");
        }
      } else if (ev === "stop") {
        teleop.log("info", "browser", "触发正常结束（stop，平滑站稳退出）");
        transport.gracefulStop?.();
      } else if (ev === "motionWave") {
        if (!s.policyLive) {
          teleop.log("warn", "browser", "策略尚未就绪（policy_live），暂不可触发挥手");
        } else if (s.motion.active) {
          transport.sendMotion("cancel", s.motion.clipId ?? "kit_wave_gentle", { blend_sec: 0.5 });
        } else {
          const vel = s.state?.loco.appliedVel ?? [0, 0, 0];
          const moving = Math.hypot(vel[0], vel[1], vel[2]) > 0.05 || rawIntent.speed > 0.05;
          if (moving) {
            teleop.log("warn", "browser", "请先停稳站立后再按 RT + A 触发上肢挥手");
          } else {
            const clipId =
              transport.backend === "wasm"
                ? "wave"
                : s.motion.availableClips.includes("kit_wave_gentle")
                  ? "kit_wave_gentle"
                  : (s.motion.availableClips[0] ?? "kit_wave_gentle");
            transport.sendMotion("play", clipId, { speed_scale: 1.0, blend_sec: 0.5 });
          }
        }
      } else if (ev === "fsmDamp" || ev === "fsmStand" || ev === "fsmWalk") {
        const target: LocoFsm =
          ev === "fsmDamp" ? "damp" : ev === "fsmStand" ? "stand" : "walk";
        void transport.requestFsm(target);
      }
    }

    if (teleop.isReArmRequired() && !rawIntent.deadman) {
      teleop.requireReArm(false);
    }

    // v1.3 安全互锁：
    // - 上肢 motion 回放期间锁定行走回零
    // - sim 模式下未放绳或放绳后 1.5s 站稳期内强制发 mode:0 零指令，防止 joint_velocity_limit_exceeded
    const harnessBlocking =
      transport.backend === "sim" &&
      (s.harness.enabled !== false ||
        (s.harness.releasedAt != null && Date.now() - s.harness.releasedAt < 1500));

    const canControl =
      s.policyLive &&
      !s.motion.active &&
      !harnessBlocking &&
      (s.session.state === "active" || s.session.state === "ready") &&
      s.estop.state === "normal" &&
      s.control.you &&
      !teleop.isReArmRequired();

    const canArm =
      (transport.backend === "wasm" || (transport.backend === "sim" && s.policyLive)) &&
      !s.motion.active &&
      s.estop.state === "normal" &&
      s.control.you;

    // v1.4 云仿真右肘增量指令：仅在非零或刚松开按键时补发一帧零速
    if (transport.backend === "sim" && transport.sendArmTeleop) {
      const armCmd = canArm ? rawIntent.arm : { upDown: 0, leftRight: 0 };
      const armActive = armCmd.upDown !== 0 || armCmd.leftRight !== 0;
      if (armActive || lastArmActive) {
        transport.sendArmTeleop({ elbow_ud: armCmd.upDown, elbow_lr: armCmd.leftRight });
        lastArmActive = armActive;
      }
    }

    const effectiveDeadman = canControl && rawIntent.deadman;
    const payload: SonicTeleopPayload = effectiveDeadman
      ? {
          deadman: true,
          mode: rawIntent.mode,
          movement: rawIntent.movement,
          facing: rawIntent.facing,
          speed: rawIntent.speed,
          height: rawIntent.height ?? -1,
          speedLevel: rawIntent.speedLevel,
          loco: rawIntent.loco,
          arm: canArm ? rawIntent.arm : { upDown: 0, leftRight: 0 },
        }
      : {
          ...makeStandPayload(rawIntent.facing, rawIntent.speedLevel),
          arm: canArm ? rawIntent.arm : { upDown: 0, leftRight: 0 },
        };

    const seq = transport.sendCmd(payload);
    if (seq > 0) teleop.recordCmdSent(seq, now);
    sentCount += 1;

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
        intent: {
          ...rawIntent,
          deadman: effectiveDeadman,
          mode: payload.mode,
          movement: payload.movement,
          speed: payload.speed,
          loco: payload.loco,
        },
        cmd: { ...teleop.get().cmd, hz, lastSeq: seq },
      });
    } else {
      teleop.set({
        intent: {
          ...rawIntent,
          deadman: effectiveDeadman,
          mode: payload.mode,
          movement: payload.movement,
          speed: payload.speed,
          loco: payload.loco,
        },
        cmd: { ...teleop.get().cmd, lastSeq: seq },
      });
    }
  }, 100);

  return () => {
    clearInterval(timer);
    if (typeof window !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("gamepaddisconnected", onPadDisconnect);
    }
    sendZeroBurst(2);
    teleop.setReader(null);
    inputSampler.stop();
  };
}
