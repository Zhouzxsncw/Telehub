import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const PORT = Number(process.env.MOCK_A_PORT || 8787);
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const LIMITS = { vx: 0.6, vy: 0.3, wz: 0.8, ax: 1.0, awz: 2.0 };
const ALLOWED = {
  zero_torque: ["damp"],
  damp: ["stand"],
  stand: ["walk", "damp", "sit"],
  walk: ["stand", "damp"],
  sit: ["stand", "damp"],
};

const stations = [
  {
    id: "station-g1-01",
    robotModel: "Unitree G1 + Dex3-1",
    scene: "工位 A · 室内行走场",
    location: "上海实验室",
    status: "idle",
    holder: null,
    queue: 0,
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
    robot: { online: true, battery: 0.86, fsm: "damp" },
  },
  {
    id: "station-g1-02",
    robotModel: "Unitree G1 + Dex3-1",
    scene: "工位 B · 通道测试场",
    location: "上海实验室",
    status: "busy",
    holder: "wang.y",
    queue: 1,
    etaS: 420,
    panorama: {
      id: "panorama",
      label: "全景（工位 B）",
      path: "S→A",
      transport: "webrtc",
      projection: "rect",
      width: 1920,
      height: 1080,
      fps: 30,
      alwaysOn: true,
    },
    robot: { online: true, battery: 0.62, fsm: "walk" },
  },
];

const sessions = new Map();
const faults = {
  lagMs: 0,
  ab: "ok",
  bc: "ok",
  denyNextFsm: false,
  denyReset: false,
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Idempotency-Key",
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

// Minimal RFC 6455 WebSocket helper (text frames + ping/pong/close)
function wsEncodeText(text) {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function attachWs(socket, onMessage, onClose) {
  let buf = Buffer.alloc(0);
  const send = (obj) => {
    if (socket.destroyed) return;
    const raw = wsEncodeText(JSON.stringify(obj));
    if (faults.lagMs > 0) {
      setTimeout(() => {
        if (!socket.destroyed) socket.write(raw);
      }, faults.lagMs);
    } else {
      socket.write(raw);
    }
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
          /* ignore bad json */
        }
      }
    }
  });
  socket.on("close", onClose);
  socket.on("error", onClose);
  return { send, close: () => socket.destroy() };
}

function pushSse(session, state, reason = "") {
  session.state = state;
  session.reason = reason;
  const payload = {
    v: 2,
    type: "session.state",
    seq: ++session.seq,
    ts: Date.now(),
    payload: { state, reason, since: Date.now(), queuePosition: 0 },
  };
  for (const res of session.sseClients) {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  }
  if (session.ws) session.ws.send(payload);
}

function makeSession(reqBody) {
  const id = `sess_${Math.random().toString(36).slice(2, 8)}`;
  const backend = reqBody.backend === "sim" ? "sim" : "real";
  const station = backend === "real" ? stations.find((s) => s.id === reqBody.stationId) : null;
  const session = {
    id,
    backend,
    stationId: station?.id,
    sceneId: reqBody.sceneId,
    robotId: reqBody.robotId,
    state: "requested",
    reason: "",
    createdAt: Date.now(),
    readyAt: null,
    seq: 0,
    sseClients: new Set(),
    ws: null,
    fsm: "damp",
    estopped: false,
    holder: "demo",
    lastCmdSeq: 0,
    cmd: { deadman: false, vx: 0, vy: 0, wz: 0 },
    vel: [0, 0, 0],
    pose: [0, 0, 0.79, 0], // x, y, z, yaw
    gait: 0,
    timer: null,
  };
  sessions.set(id, session);
  if (station) {
    station.status = "busy";
    station.holder = "demo";
  }

  const timeline = [
    [600, "allocating", "正在分配 B 端执行沙盒"],
    [1400, "preflight", backend === "real" ? "C 已连上，等待预检" : "B 仿真沙盒已就绪"],
    [2200, "ready", "环境就绪"],
  ];
  for (const [ms, st, reason] of timeline) {
    setTimeout(() => {
      if (session.state === "ended" || session.state === "failed") return;
      if (st === "ready") session.readyAt = Date.now();
      pushSse(session, st, reason);
    }, ms);
  }
  return session;
}

function applyFaultCommand(line) {
  const parts = line.trim().split(/\s+/);
  const cmd = parts[0];
  if (!cmd) return;
  if (cmd === "lag") {
    faults.lagMs = Math.max(0, Number(parts[1]) || 0);
    console.log(`[mock-a] lagMs = ${faults.lagMs}`);
  } else if (cmd === "drop" && parts[1] === "ab") {
    faults.ab = "down";
    for (const s of sessions.values()) {
      s.estopped = true;
      s.fsm = "damp";
      pushSse(s, "estopped", "A↔B watchdog 超时");
    }
    console.log("[mock-a] A-B link DOWN → estopped");
  } else if (cmd === "drop" && parts[1] === "bc") {
    faults.bc = "down";
    for (const s of sessions.values()) {
      s.estopped = true;
      s.fsm = "damp";
      pushSse(s, "estopped", "B↔C watchdog 超时");
    }
    console.log("[mock-a] B-C link DOWN → estopped");
  } else if (cmd === "intercept") {
    for (const s of sessions.values()) {
      if (s.ws) {
        s.ws.send({
          v: 2,
          type: "safety.intercept",
          seq: ++s.seq,
          ts: Date.now(),
          payload: {
            rule: "attitude",
            hop: "B",
            detail: "pitch 0.38 > 0.35 rad",
            action: "zero_vel",
          },
        });
      }
    }
    console.log("[mock-a] injected safety.intercept");
  } else if (cmd === "deny") {
    faults.denyNextFsm = true;
    console.log("[mock-a] next FSM request will be denied");
  } else if (cmd === "deny-reset") {
    faults.denyReset = true;
    console.log("[mock-a] estop reset will be denied until 'ok'");
  } else if (cmd === "kill") {
    for (const s of sessions.values()) {
      if (s.ws) s.ws.close();
    }
    console.log("[mock-a] killed all WS connections");
  } else if (cmd === "ok") {
    faults.lagMs = 0;
    faults.ab = "ok";
    faults.bc = "ok";
    faults.denyNextFsm = false;
    faults.denyReset = false;
    console.log("[mock-a] all faults cleared");
  } else {
    console.log("[mock-a] commands: lag <ms> | drop ab | drop bc | intercept | deny | deny-reset | kill | ok");
  }
}

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, 204, {});
  const url = new URL(req.url || "/", `http://localhost:${PORT}`);
  const p = url.pathname;

  if (req.method === "POST" && p === "/__fault") {
    const body = await readBody(req);
    if (body.cmd) applyFaultCommand(String(body.cmd));
    return sendJson(res, 200, { ok: true, faults });
  }

  if (req.method === "GET" && p === "/v1/stations") {
    return sendJson(res, 200, { items: stations });
  }

  const panoMatch = p.match(/^\/v1\/stations\/([^/]+)\/panorama$/);
  if (req.method === "GET" && panoMatch) {
    return sendJson(res, 200, { stationId: panoMatch[1], whepUrl: null, mock: true });
  }

  if (req.method === "POST" && p === "/v1/sessions") {
    const body = await readBody(req);
    if (body.backend === "real") {
      const st = stations.find((s) => s.id === body.stationId);
      if (!st) return sendJson(res, 404, { code: "STATION_OFFLINE", message: "工位不存在" });
      if (st.status === "busy") {
        return sendJson(res, 409, {
          code: "LEASE_CONFLICT",
          message: `工位已被 ${st.holder} 占用`,
          details: { holder: st.holder, etaS: st.etaS ?? 300 },
        });
      }
    }
    const s = makeSession(body);
    return sendJson(res, 201, {
      id: s.id,
      backend: s.backend,
      stationId: s.stationId,
      sceneId: s.sceneId,
      robotId: s.robotId,
      state: s.state,
      createdAt: s.createdAt,
    });
  }

  const sessMatch = p.match(/^\/v1\/sessions\/([^/]+)(\/events|\/estop|\/media)?$/);
  if (sessMatch) {
    const s = sessions.get(sessMatch[1]);
    const sub = sessMatch[2] || "";
    if (!s) return sendJson(res, 404, { code: "INTERNAL", message: "会话不存在" });

    if (req.method === "GET" && sub === "") {
      return sendJson(res, 200, {
        id: s.id,
        backend: s.backend,
        stationId: s.stationId,
        state: s.state,
        reason: s.reason,
        createdAt: s.createdAt,
        readyAt: s.readyAt,
      });
    }

    if (req.method === "GET" && sub === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "Access-Control-Allow-Origin": "*",
      });
      s.sseClients.add(res);
      res.write(
        `data: ${JSON.stringify({
          v: 2,
          type: "session.state",
          seq: ++s.seq,
          ts: Date.now(),
          payload: { state: s.state, reason: s.reason, since: Date.now(), queuePosition: 0 },
        })}\n\n`,
      );
      req.on("close", () => s.sseClients.delete(res));
      return;
    }

    if (req.method === "POST" && sub === "/estop") {
      s.estopped = true;
      s.fsm = "damp";
      pushSse(s, "estopped", "REST 急停");
      return sendJson(res, 200, {
        hops: { a: true, b: faults.ab === "ok", c: s.backend === "real" ? faults.bc === "ok" : undefined },
        latched: true,
      });
    }

    if (req.method === "GET" && sub === "/media") {
      return sendJson(res, 200, {
        sessionId: s.id,
        cameras: [
          { id: "ego", whepUrl: null, mock: true },
          { id: "panorama", whepUrl: null, mock: true },
        ],
      });
    }

    if (req.method === "DELETE" && sub === "") {
      pushSse(s, "ending", "用户结束会话");
      setTimeout(() => {
        pushSse(s, "ended", "会话已结束");
        if (s.timer) clearInterval(s.timer);
        if (s.ws) s.ws.close();
        if (s.stationId) {
          const st = stations.find((x) => x.id === s.stationId);
          if (st) {
            st.status = "idle";
            st.holder = null;
          }
        }
      }, 200);
      return sendJson(res, 200, { ok: true });
    }
  }

  sendJson(res, 404, { code: "INTERNAL", message: `Not found: ${p}` });
});

server.on("upgrade", (req, socket) => {
  const url = new URL(req.url || "/", `http://localhost:${PORT}`);
  const match = url.pathname.match(/^\/v1\/sessions\/([^/]+)\/control$/);
  const key = req.headers["sec-websocket-key"];
  if (!match || !key) {
    socket.destroy();
    return;
  }
  const session = sessions.get(match[1]);
  if (!session) {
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

  const client = attachWs(
    socket,
    (msg, send) => {
      if (msg.type === "hello") {
        const cameras =
          session.backend === "sim"
            ? [
                { id: "ego", label: "第一人称（云仿真）", path: "B→A", transport: "local_render", projection: "rect", width: 1280, height: 720, fps: 30 },
                { id: "panorama", label: "第三视角（云仿真）", path: "B→A", transport: "local_render", projection: "rect", width: 1280, height: 720, fps: 30 },
              ]
            : [
                { id: "ego", label: "第一人称", path: "C→B→A", transport: "webrtc", projection: "rect", width: 1280, height: 720, fps: 30 },
                { id: "panorama", label: "全景", path: "S→A", transport: "webrtc", projection: "rect", width: 1920, height: 1080, fps: 30, alwaysOn: true },
              ];
        send({
          v: 2,
          type: "hello_ack",
          seq: ++session.seq,
          ts: Date.now(),
          payload: {
            sessionId: session.id,
            backend: session.backend,
            stationId: session.stationId,
            model: "unitree_g1_dex3",
            assetRef: { id: "unitree-g1-dex3", sha256: "mock-g1-v1", entry: "g1_with_hands.xml" },
            cameras,
            loco: { fsmStates: ["zero_torque", "damp", "stand", "walk", "sit"], limits: LIMITS },
            control: { holder: session.holder, you: session.holder === "demo" },
            estop: { state: session.estopped ? "latched" : "normal", hardwareHealthy: true },
            serverVersions: [2, 2],
          },
        });
        if (msg.payload?.resumeSeq) {
          pushSse(session, session.estopped ? "estopped" : "ready", "断线重连完成，请重新使能");
        }
      } else if (msg.type === "ping") {
        send({ v: 2, type: "pong", seq: ++session.seq, ts: Date.now(), payload: { t0: msg.payload?.t0 ?? Date.now(), tA: Date.now() } });
      } else if (msg.type === "teleop.cmd") {
        session.lastCmdSeq = msg.seq || session.lastCmdSeq;
        const p = msg.payload || {};
        session.cmd = {
          deadman: !!p.deadman,
          vx: p.loco?.vx ?? 0,
          vy: p.loco?.vy ?? 0,
          wz: p.loco?.wz ?? 0,
        };
        if (!session.estopped && session.state === "ready" && session.cmd.deadman) {
          pushSse(session, "active");
        } else if (!session.estopped && session.state === "active" && !session.cmd.deadman) {
          pushSse(session, "ready");
        }
      } else if (msg.type === "loco.fsm") {
        const target = msg.payload?.target;
        const reqId = msg.payload?.reqId || "";
        if (faults.denyNextFsm) {
          faults.denyNextFsm = false;
          send({
            v: 2,
            type: "loco.fsm_ack",
            seq: ++session.seq,
            ts: Date.now(),
            payload: { reqId, ok: false, code: "FSM_TRANSITION_DENIED", message: "模拟拒绝：当前姿态不允许切换" },
          });
          return;
        }
        if (session.estopped) {
          send({
            v: 2,
            type: "loco.fsm_ack",
            seq: ++session.seq,
            ts: Date.now(),
            payload: { reqId, ok: false, code: "ESTOP_LATCHED", message: "急停已锁存" },
          });
          return;
        }
        const allowed = ALLOWED[session.fsm] || [];
        if (target === session.fsm || allowed.includes(target)) {
          session.fsm = target;
          send({ v: 2, type: "loco.fsm_ack", seq: ++session.seq, ts: Date.now(), payload: { reqId, ok: true } });
        } else {
          send({
            v: 2,
            type: "loco.fsm_ack",
            seq: ++session.seq,
            ts: Date.now(),
            payload: { reqId, ok: false, code: "FSM_TRANSITION_DENIED", message: `${session.fsm} 不允许切至 ${target}` },
          });
        }
      } else if (msg.type === "control.release") {
        session.holder = null;
        send({ v: 2, type: "control.revoked", seq: ++session.seq, ts: Date.now(), payload: { holder: null, reason: "user_release" } });
      } else if (msg.type === "control.request") {
        session.holder = "demo";
        send({ v: 2, type: "control.granted", seq: ++session.seq, ts: Date.now(), payload: { holder: "demo" } });
      } else if (msg.type === "estop") {
        session.estopped = true;
        session.fsm = "damp";
        session.vel = [0, 0, 0];
        send({
          v: 2,
          type: "estop_ack",
          seq: ++session.seq,
          ts: Date.now(),
          payload: {
            reqId: msg.payload?.reqId || "",
            hops: { a: true, b: faults.ab === "ok", c: session.backend === "real" ? faults.bc === "ok" : undefined },
            latched: true,
          },
        });
        pushSse(session, "estopped", `急停 (${msg.payload?.source || "ui"})`);
      } else if (msg.type === "estop_reset") {
        const reqId = msg.payload?.reqId || "";
        if (faults.denyReset || faults.ab !== "ok" || (session.backend === "real" && faults.bc !== "ok")) {
          send({
            v: 2,
            type: "estop_reset_ack",
            seq: ++session.seq,
            ts: Date.now(),
            payload: { reqId, ok: false, code: "BRIDGE_DOWN" },
          });
          return;
        }
        session.estopped = false;
        send({ v: 2, type: "estop_reset_ack", seq: ++session.seq, ts: Date.now(), payload: { reqId, ok: true } });
        pushSse(session, "ready", "急停已复位");
      }
    },
    () => {
      if (session.ws === client) session.ws = null;
      if (session.timer) clearInterval(session.timer);
      session.cmd = { deadman: false, vx: 0, vy: 0, wz: 0 };
    },
  );

  session.ws = client;
  if (session.timer) clearInterval(session.timer);
  session.timer = setInterval(() => {
    if (!session.ws) return;
    const dt = 1 / 30;
    const active = !session.estopped && session.fsm === "walk" && session.cmd.deadman && session.holder === "demo";
    const want = active ? [session.cmd.vx, session.cmd.vy, session.cmd.wz] : [0, 0, 0];
    const clamped = [];
    const lims = [LIMITS.vx, LIMITS.vy, LIMITS.wz];
    const rates = [LIMITS.ax, LIMITS.ax, LIMITS.awz];
    for (let i = 0; i < 3; i++) {
      const target = Math.max(-lims[i], Math.min(lims[i], want[i]));
      const diff = target - session.vel[i];
      const maxD = rates[i] * dt;
      if (Math.abs(diff) > maxD) {
        session.vel[i] += Math.sign(diff) * maxD;
        clamped.push(["vx", "vy", "wz"][i]);
      } else {
        session.vel[i] = target;
      }
    }
    session.pose[3] += session.vel[2] * dt;
    const c = Math.cos(session.pose[3]);
    const s = Math.sin(session.pose[3]);
    session.pose[0] += (session.vel[0] * c - session.vel[1] * s) * dt;
    session.pose[1] += (session.vel[0] * s + session.vel[1] * c) * dt;
    const targetZ = session.fsm === "stand" || session.fsm === "walk" ? 0.79 : 0.54;
    session.pose[2] += Math.max(-0.25 * dt, Math.min(0.25 * dt, targetZ - session.pose[2]));

    const half = session.pose[3] * 0.5;
    const quat = [Math.cos(half), 0, 0, Math.sin(half)];

    // Provide qpos for backend=sim so StateView can drive MuJoCo FK + three.js
    let qpos;
    if (session.backend === "sim") {
      qpos = new Array(50).fill(0);
      qpos[0] = session.pose[0];
      qpos[1] = session.pose[1];
      qpos[2] = session.pose[2];
      qpos[3] = quat[0];
      qpos[4] = quat[1];
      qpos[5] = quat[2];
      qpos[6] = quat[3];
      const speedMag = Math.hypot(session.vel[0], session.vel[1], session.vel[2] * 0.4);
      if (session.fsm === "walk" && speedMag > 0.02) {
        session.gait += dt * 1.8 * Math.PI * 2;
        const amp = Math.min(0.32, speedMag * 0.45);
        qpos[7] = Math.sin(session.gait) * amp; // left_hip_pitch
        qpos[10] = Math.max(0, -qpos[7]) * 1.1; // left_knee
        qpos[13] = Math.sin(session.gait + Math.PI) * amp; // right_hip_pitch
        qpos[16] = Math.max(0, -qpos[13]) * 1.1; // right_knee
      }
    }

    const now = Date.now();
    session.ws.send({
      v: 2,
      type: "teleop.state",
      seq: ++session.seq,
      ts: now,
      payload: {
        lastCmdSeq: session.lastCmdSeq,
        backend: session.backend,
        clock: { robot: now - 14, b: now - 2, a: now },
        loco: {
          fsm: session.fsm,
          allowed: session.estopped ? [] : ALLOWED[session.fsm] || [],
          cmdVel: [session.cmd.vx, session.cmd.vy, session.cmd.wz],
          appliedVel: [...session.vel],
          measVel: [session.vel[0] * 0.96, session.vel[1] * 0.96, session.vel[2] * 0.96],
        },
        base: { pos: [session.pose[0], session.pose[1], session.pose[2]], quat, rpy: [0, 0, session.pose[3]] },
        qpos,
        safety: {
          clamped,
          attitude: { roll: 0.01, pitch: 0.02, limit: 0.35 },
          watchdog: { a_b: faults.ab, b_c: session.backend === "real" ? faults.bc : "unknown" },
        },
        links: {
          a_b: { rttMs: 0.9 },
          b_c: session.backend === "real" ? { rttMs: faults.lagMs ? 12 + faults.lagMs * 0.1 : 11.8, loss: 0 } : undefined,
        },
        robot: { battery: 0.84, tempMaxC: 48, hardwareEstop: false },
      },
    });
  }, 33);
});

server.listen(PORT, () => {
  console.log(`[mock-a] listening on http://localhost:${PORT} (WS + SSE + REST)`);
  console.log("[mock-a] commands: lag <ms> | drop ab | drop bc | intercept | deny | deny-reset | kill | ok");
});

if (process.stdin.isTTY) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "" });
  rl.on("line", applyFaultCommand);
}
