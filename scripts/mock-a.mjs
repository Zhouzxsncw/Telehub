import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const PORT = Number(process.env.MOCK_A_PORT || 8000);
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const PANORAMIC_WHEP_URL = process.env.MEDIAMTX_PANORAMIC_WHEP_URL || null;

// Minimal valid 1x1 JPEG bytes for 10 Hz binary /ws/video
const TINY_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64",
);

const stations = [
  {
    id: "station-g1-01",
    robotModel: "Unitree G1 + Dex3-1",
    scene: "工位 A · 室内行走场",
    location: "上海实验室",
    status: "idle",
    holder: null,
    queue: 0,
    host: "192.168.1.100",
    panorama: {
      id: "panorama",
      label: "全景（工位 A）",
      path: "S→A",
      transport: "webrtc",
      projection: "rect",
      width: 1920,
      height: 1080,
      fps: 30,
      alwaysOn: true,
    },
    robot: { online: true, battery: 0.86, fsm: "stand" },
  },
];

// Single-machine exclusive lease (mvp_python_react.md §5.2)
let activeLease = null; // { session_id, client_id, backend, station_id, created_at }
const sessions = new Map();
const faults = { lagMs: 0 };

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        resolve({});
      }
    });
  });
}

function wsEncodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function attachWs(socket, onMessage, onClose) {
  let buf = Buffer.alloc(0);
  const send = (obj) => {
    if (socket.destroyed) return;
    const raw = wsEncodeFrame(0x1, Buffer.from(JSON.stringify(obj), "utf8"));
    if (faults.lagMs > 0) {
      setTimeout(() => {
        if (!socket.destroyed) socket.write(raw);
      }, faults.lagMs);
    } else {
      socket.write(raw);
    }
  };
  const sendBinary = (binBuf) => {
    if (socket.destroyed) return;
    socket.write(wsEncodeFrame(0x2, binBuf));
  };

  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const need = offset + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let data = buf.subarray(offset + (masked ? 4 : 0), need);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) unmasked[i] = data[i] ^ mask[i % 4];
        data = unmasked;
      }
      buf = buf.subarray(need);

      if (opcode === 0x8) {
        socket.end();
        return;
      }
      if (opcode === 0x9) {
        socket.write(Buffer.from([0x8a, 0x00]));
        continue;
      }
      if (opcode === 0x1) {
        try {
          onMessage(JSON.parse(data.toString("utf8")), send);
        } catch {
          /* ignore */
        }
      }
    }
  });
  socket.on("close", onClose);
  socket.on("error", onClose);
  return { send, sendBinary, close: () => socket.destroy() };
}

function releaseLease(sessionId) {
  if (activeLease && activeLease.session_id === sessionId) {
    activeLease = null;
    stations[0].status = "idle";
    stations[0].holder = null;
  }
  const s = sessions.get(sessionId);
  if (s) {
    if (s.stateTimer) clearInterval(s.stateTimer);
    if (s.hbWatchTimer) clearInterval(s.hbWatchTimer);
    if (s.videoTimer) clearInterval(s.videoTimer);
    if (s.warmupTimer) clearTimeout(s.warmupTimer);
    if (s.ws) s.ws.close();
    if (s.videoWs) s.videoWs.close();
    sessions.delete(sessionId);
  }
}

function createSessionState(lease) {
  const s = {
    session_id: lease.session_id,
    backend: lease.backend,
    mode: "teleop",
    live: false,
    latched: false,
    connected: false,
    lastHbAt: Date.now(),
    lastTeleopAt: Date.now(),
    ws: null,
    videoWs: null,
    cmd: { mode: 0, movement: [0, 0, 0], facing: [1, 0, 0], speed: 0 },
    pose: [0, 0, 0.78], // x, y, z
    yaw: 0,
    vel: [0, 0, 0],
    gait: 0,
    motionActive: false,
    motionElapsed: 0,
    motionDuration: 2.5,
    motionBlend: 0.5,
    motionClip: "wave",
    stateTimer: null,
    hbWatchTimer: null,
    videoTimer: null,
    warmupTimer: null,
  };
  sessions.set(lease.session_id, s);
  return s;
}

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, 204, {});
  const url = new URL(req.url || "/", `http://localhost:${PORT}`);
  const p = url.pathname;

  if (req.method === "GET" && p === "/v1/stations") {
    return sendJson(res, 200, { items: stations });
  }

  if (req.method === "GET" && p === "/api/lease") {
    return sendJson(res, 200, {
      active_lease: activeLease,
      panoramic_whep_url: PANORAMIC_WHEP_URL,
    });
  }

  if (req.method === "POST" && p === "/api/lease") {
    if (activeLease) {
      return sendJson(res, 409, {
        code: "LEASE_CONFLICT",
        message: "当前已有活跃控制者",
        details: { holder: activeLease.client_id, session_id: activeLease.session_id },
      });
    }
    const body = await readBody(req);
    const session_id = `sess_${randomUUID().slice(0, 8)}`;
    const backend = body.backend === "real" ? "real" : "sim";
    activeLease = {
      session_id,
      client_id: body.client_id || "browser",
      backend,
      station_id: body.station_id,
      created_at: Date.now() / 1000,
    };
    stations[0].status = "busy";
    stations[0].holder = activeLease.client_id;
    createSessionState(activeLease);
    return sendJson(res, 200, {
      session_id,
      ws_control_url: `ws://localhost:${PORT}/ws/control?session_id=${session_id}`,
      ws_video_url: `ws://localhost:${PORT}/ws/video?session_id=${session_id}`,
      panoramic_whep_url: PANORAMIC_WHEP_URL,
    });
  }

  const delMatch = p.match(/^\/api\/lease\/([^/]+)$/);
  if (req.method === "DELETE" && delMatch) {
    releaseLease(delMatch[1]);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === "POST" && p === "/__fault") {
    const body = await readBody(req);
    const cmd = String(body.cmd || "").trim();
    if (cmd.startsWith("lag ")) faults.lagMs = Math.max(0, Number(cmd.split(/\s+/)[1]) || 0);
    if (cmd === "ok") faults.lagMs = 0;
    return sendJson(res, 200, { ok: true, faults });
  }

  sendJson(res, 404, { code: "INTERNAL", message: `Not found: ${p}` });
});

server.on("upgrade", (req, socket) => {
  const url = new URL(req.url || "/", `http://localhost:${PORT}`);
  const key = req.headers["sec-websocket-key"];
  const sid = url.searchParams.get("session_id");
  if (!key || !sid || !activeLease || activeLease.session_id !== sid) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  const s = sessions.get(sid);
  if (!s) {
    socket.destroy();
    return;
  }

  const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"),
  );

  // /ws/video: 10 Hz Binary JPEG frames ([0..7] float64 BE ts + [8..N] JPEG)
  if (url.pathname === "/ws/video") {
    const vClient = attachWs(
      socket,
      () => {},
      () => {
        if (s.videoWs === vClient) s.videoWs = null;
        if (s.videoTimer) clearInterval(s.videoTimer);
      },
    );
    s.videoWs = vClient;
    s.videoTimer = setInterval(() => {
      if (!s.videoWs) return;
      const hdr = Buffer.alloc(8);
      hdr.writeDoubleBE(Date.now() / 1000, 0);
      s.videoWs.sendBinary(Buffer.concat([hdr, TINY_JPEG]));
    }, 100);
    return;
  }

  // /ws/control: Flat A↔B v1.2 JSON protocol
  if (url.pathname !== "/ws/control") {
    socket.destroy();
    return;
  }

  const sendEv = (event, data = {}) => {
    if (!s.ws) return;
    s.ws.send({ type: "event", session_id: s.session_id, event, ts: Date.now() / 1000, data });
  };

  const client = attachWs(
    socket,
    (msg, send) => {
      if (msg.type === "status") {
        send({
          type: "status",
          session: s.connected
            ? {
                session_id: s.session_id,
                mode: s.mode,
                backend: s.backend,
                live: s.live,
                motion_active: s.motionActive,
              }
            : null,
          latched: s.latched,
          bridge_host: "127.0.0.1",
          available_clips: ["wave"],
        });
        return;
      }

      if (msg.session_id && msg.session_id !== s.session_id) return;

      if (msg.type === "connect") {
        s.connected = true;
        s.mode = msg.mode || "teleop";
        s.backend = msg.backend || s.backend;
        s.lastHbAt = Date.now();
        if (s.backend === "sim" && msg.reset_sim !== false) {
          s.pose = [0, 0, 0.78];
          s.yaw = 0;
          s.vel = [0, 0, 0];
        }
        if (s.mode === "observe") {
          s.live = true;
          sendEv("connected", { mode: s.mode, backend: s.backend });
          return;
        }
        sendEv("session_started", { mode: s.mode, backend: s.backend });
        // 1.5s TRT warmup simulation (§5.4)
        s.warmupTimer = setTimeout(() => {
          if (!s.ws || s.latched) return;
          s.live = true;
          sendEv("policy_live", { mode: s.mode });
        }, 1500);
      } else if (msg.type === "heartbeat") {
        s.lastHbAt = Date.now();
        send({
          type: "heartbeat_ack",
          session_id: s.session_id,
          seq: msg.seq ?? 0,
          a_ts: msg.a_ts ?? Date.now() / 1000,
          b_ts: Date.now() / 1000,
        });
      } else if (msg.type === "teleop") {
        if (!s.live || s.latched) return;
        s.lastTeleopAt = Date.now();
        s.cmd = {
          mode: msg.mode ?? 0,
          movement: msg.movement ?? [0, 0, 0],
          facing: msg.facing ?? [1, 0, 0],
          speed: Math.min(0.8, Math.max(0, msg.speed ?? 0)),
        };
      } else if (msg.type === "motion") {
        const clip_id = msg.clip_id || "wave";
        const blend_sec = msg.blend_sec ?? 0.5;
        if (msg.action === "cancel") {
          if (s.motionActive) {
            s.motionActive = false;
            sendEv("motion_done", { clip_id, status: "canceled" });
          }
          return;
        }
        if (!s.live) return sendEv("motion_rejected", { clip_id, reason: "not_live" });
        if (s.motionActive) return sendEv("motion_rejected", { clip_id, reason: "busy" });
        if (Math.hypot(s.vel[0], s.vel[1]) > 0.05) {
          return sendEv("motion_rejected", { clip_id, reason: "not_standing" });
        }
        if (clip_id !== "wave") return sendEv("motion_rejected", { clip_id, reason: "clip_not_found" });
        s.motionActive = true;
        s.motionClip = clip_id;
        s.motionBlend = blend_sec;
        s.motionDuration = 2.5;
        s.motionElapsed = 0;
        sendEv("motion_started", { clip_id, duration_sec: s.motionDuration });
      } else if (msg.type === "reset") {
        if (s.backend === "sim") {
          s.pose = [0, 0, 0.78];
          s.yaw = 0;
          s.vel = [0, 0, 0];
          s.motionActive = false;
          sendEv("sim_reset_done");
        }
      } else if (msg.type === "stop") {
        s.live = false;
        s.motionActive = false;
        s.vel = [0, 0, 0];
        sendEv("session_stopped", { reason: "a_request" });
        sendEv("client_exit", { rc: 0 });
      } else if (msg.type === "estop") {
        s.latched = true;
        s.live = false;
        s.motionActive = false;
        s.vel = [0, 0, 0];
        sendEv("safety_trip", { detail: msg.reason || "user_click" });
        sendEv("session_stopped", { reason: "a_estop" });
        sendEv("client_exit", { rc: 1 });
      }
    },
    () => {
      // Auto-release lease on browser disconnect (§5.2)
      releaseLease(s.session_id);
    },
  );

  s.ws = client;

  // 1.0s heartbeat watchdog (§5.4)
  s.hbWatchTimer = setInterval(() => {
    if (!s.connected || s.latched) return;
    if (Date.now() - s.lastHbAt > 1000) {
      s.latched = true;
      s.live = false;
      s.motionActive = false;
      s.vel = [0, 0, 0];
      sendEv("session_stopped", { reason: "a_heartbeat_timeout" });
      sendEv("client_exit", { rc: 1 });
    }
  }, 200);

  // 20 Hz state publisher (§5.4)
  s.stateTimer = setInterval(() => {
    if (!s.ws) return;
    const dt = 0.05;
    const teleopTimedOut = Date.now() - s.lastTeleopAt > 1000;
    const canWalk = s.live && !s.latched && !s.motionActive && !teleopTimedOut && s.cmd.mode > 0;

    const targetYaw = Math.atan2(s.cmd.facing[1] || 0, s.cmd.facing[0] || 1);
    let yawDiff = targetYaw - s.yaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    const wz = s.live && !s.latched ? Math.max(-1.2, Math.min(1.2, yawDiff * 4)) : 0;
    s.yaw += wz * dt;

    const vx = canWalk ? s.cmd.movement[0] * s.cmd.speed : 0;
    const vy = canWalk ? s.cmd.movement[1] * s.cmd.speed : 0;
    s.vel[0] += (vx - s.vel[0]) * Math.min(1, dt * 6);
    s.vel[1] += (vy - s.vel[1]) * Math.min(1, dt * 6);

    const c = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    s.pose[0] += (s.vel[0] * c - s.vel[1] * sn) * dt;
    s.pose[1] += (s.vel[0] * sn + s.vel[1] * c) * dt;

    const half = s.yaw * 0.5;
    const quat = [Math.cos(half), 0, 0, Math.sin(half)];

    const q29 = new Array(29).fill(0);
    const dq29 = new Array(29).fill(0);
    const speedMag = Math.hypot(s.vel[0], s.vel[1]);
    if (speedMag > 0.02) {
      s.gait += dt * 1.8 * Math.PI * 2;
      const amp = Math.min(0.32, speedMag * 0.45);
      q29[0] = Math.sin(s.gait) * amp;
      q29[3] = Math.max(0, -q29[0]) * 1.1;
      q29[6] = Math.sin(s.gait + Math.PI) * amp;
      q29[9] = Math.max(0, -q29[6]) * 1.1;
    }
    if (s.motionActive) {
      s.motionElapsed += dt;
      if (s.motionElapsed >= s.motionDuration) {
        s.motionActive = false;
        sendEv("motion_done", { clip_id: s.motionClip, status: "completed" });
      } else {
        const b = s.motionBlend;
        const blend = Math.min(1, s.motionElapsed / b, (s.motionDuration - s.motionElapsed) / b);
        const wave = Math.sin(s.motionElapsed * 5.0) * 0.4;
        q29[22] = -1.4 * blend;
        q29[23] = (-0.55 + wave * 0.5) * blend;
        q29[25] = (0.7 + wave) * blend;
      }
    }

    const nowSec = Date.now() / 1000;
    s.ws.send({
      type: "state",
      session_id: s.session_id,
      ts: nowSec,
      mode_machine: 4,
      arms: {
        g1_full_body: { q: q29, dq: dq29 },
        g1_upper_body: { q: q29.slice(12), dq: dq29.slice(12) },
      },
      base: { pos: [...s.pose], vel: [...s.vel] },
      imu: { quat, omega: [0, 0, wz], ts: nowSec },
    });
  }, 50);
});

server.listen(PORT, () => {
  console.log(`[mock-a] listening on http://localhost:${PORT} (/api/lease + /ws/control + /ws/video)`);
});

if (process.stdin.isTTY) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "" });
  rl.on("line", (line) => {
    const t = line.trim();
    if (t.startsWith("lag ")) {
      faults.lagMs = Math.max(0, Number(t.split(/\s+/)[1]) || 0);
      console.log(`[mock-a] lagMs = ${faults.lagMs}`);
    } else if (t === "ok") {
      faults.lagMs = 0;
      console.log("[mock-a] faults cleared");
    }
  });
}
