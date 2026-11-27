export type WhepHandle = {
  close: () => void;
};

export async function playWhep(opts: {
  url: string | null;
  token?: string;
  label: string;
  video: HTMLVideoElement;
  onStatus: (status: "connecting" | "live" | "error", error?: string) => void;
  onLatency?: (ms: number | null) => void;
}): Promise<WhepHandle> {
  const { url, token, label, video, onStatus, onLatency } = opts;

  // Mock fallback: synthesize a live MediaStream from a canvas with timestamp
  if (!url) {
    onStatus("connecting");
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext("2d");
    let raf = 0;
    let frame = 0;
    const draw = () => {
      frame += 1;
      if (ctx) {
        const g = ctx.createLinearGradient(0, 0, 0, 360);
        g.addColorStop(0, "#1c2a24");
        g.addColorStop(1, "#111916");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 640, 360);

        ctx.strokeStyle = "rgba(130, 195, 165, 0.16)";
        ctx.lineWidth = 1;
        for (let x = 0; x < 640; x += 40) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, 360);
          ctx.stroke();
        }
        for (let y = 0; y < 360; y += 40) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(640, y);
          ctx.stroke();
        }

        const pulse = Math.sin(frame * 0.06) * 26;
        ctx.strokeStyle = "rgba(92, 214, 155, 0.5)";
        ctx.strokeRect(240 + pulse, 110, 160, 140);

        ctx.fillStyle = "#d9ede3";
        ctx.font = "600 18px monospace";
        ctx.fillText(`MOCK WHEP · ${label}`, 24, 42);
        ctx.fillStyle = "#8cb8a2";
        ctx.font = "14px monospace";
        ctx.fillText(new Date().toISOString().slice(11, 23), 24, 68);
        ctx.fillText(`frame ${frame}`, 24, 92);
      }
      raf = requestAnimationFrame(draw);
    };
    draw();

    const stream = canvas.captureStream(30);
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play().catch(() => {});
    onStatus("live");
    onLatency?.(38);

    return {
      close: () => {
        cancelAnimationFrame(raf);
        stream.getTracks().forEach((t) => t.stop());
        video.srcObject = null;
      },
    };
  }

  onStatus("connecting");
  const pc = new RTCPeerConnection();
  pc.addTransceiver("video", { direction: "recvonly" });

  let resourceUrl: string | null = null;
  let statsTimer: ReturnType<typeof setInterval> | null = null;

  pc.ontrack = (ev) => {
    video.srcObject = ev.streams[0] ?? new MediaStream([ev.track]);
    video.muted = true;
    video.playsInline = true;
    void video.play().catch(() => {});
    onStatus("live");
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
      onStatus("error", "MEDIA_UNAVAILABLE");
    }
  };

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const headers: Record<string, string> = { "Content-Type": "application/sdp" };
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetch(url, { method: "POST", headers, body: offer.sdp });
    if (!res.ok) throw new Error(`WHEP HTTP ${res.status}`);
    resourceUrl = res.headers.get("Location");
    const answerSdp = await res.text();
    await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });

    statsTimer = setInterval(async () => {
      try {
        const stats = await pc.getStats();
        stats.forEach((report) => {
          if (
            report.type === "inbound-rtp" &&
            report.kind === "video" &&
            typeof report.jitterBufferDelay === "number" &&
            typeof report.jitterBufferEmittedCount === "number" &&
            report.jitterBufferEmittedCount > 0
          ) {
            const ms = Math.round((report.jitterBufferDelay / report.jitterBufferEmittedCount) * 1000);
            onLatency?.(ms);
          }
        });
      } catch {
        /* ignore */
      }
    }, 1000);
  } catch (err) {
    pc.close();
    onStatus("error", err instanceof Error ? err.message : "MEDIA_UNAVAILABLE");
    return { close: () => {} };
  }

  return {
    close: () => {
      if (statsTimer) clearInterval(statsTimer);
      pc.close();
      video.srcObject = null;
      if (resourceUrl) {
        const delUrl = new URL(resourceUrl, url).toString();
        void fetch(delUrl, {
          method: "DELETE",
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        }).catch(() => {});
      }
    },
  };
}
