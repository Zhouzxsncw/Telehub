import { appendAuthTokenToWsUrl } from "@/lib/api/client";
import { parseBinaryVideoFrame } from "@/lib/contract/edgeProtocol";
import { teleop } from "@/lib/teleop/store";

export type JpegWsHandle = {
  close: () => void;
};

/**
 * v1.2 §0.1 & §6.4 独立视频通道客户端：
 * - 使用 parseBinaryVideoFrame 解包 [0..7] float64 BE ts + [8..N] 裸 JPEG
 * - 使用 createImageBitmap 零闪烁绘制，队列深度 1 丢旧帧
 * - 自动兼容主控通道内 Legacy JSON `video` 帧降级
 */
export function playJpegWs(opts: {
  url: string;
  canvas: HTMLCanvasElement;
  legacyFallback?: boolean;
  onStatus: (status: "connecting" | "live" | "error", error?: string) => void;
  onStats?: (stats: { fps: number; ts: number }) => void;
}): JpegWsHandle {
  const { url, canvas, onStatus, onStats } = opts;
  const ctx = canvas.getContext("2d");

  let closed = false;
  let decoding = false;
  let live = false;
  let pending: { blob: Blob; ts: number } | null = null;
  let frames = 0;
  let fpsStart = performance.now();
  let fps = 0;

  const drawNext = async () => {
    if (closed || decoding || !pending || !ctx) return;
    const item = pending;
    pending = null;
    decoding = true;
    try {
      const bitmap = await createImageBitmap(item.blob);
      if (!closed) {
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        frames += 1;
        const now = performance.now();
        if (now - fpsStart >= 1000) {
          fps = Math.round((frames * 1000) / (now - fpsStart));
          frames = 0;
          fpsStart = now;
          onStats?.({ fps, ts: item.ts });
        }
        if (!live) {
          live = true;
          onStatus("live");
        }
      } else {
        bitmap.close();
      }
    } catch {
      /* ignore corrupt jpeg */
    } finally {
      decoding = false;
      if (pending && !closed) void drawNext();
    }
  };

  onStatus("connecting");
  const ws = new WebSocket(appendAuthTokenToWsUrl(url));
  ws.binaryType = "arraybuffer";

  ws.onmessage = (ev) => {
    if (closed) return;
    if (ev.data instanceof ArrayBuffer) {
      const parsed = parseBinaryVideoFrame(ev.data);
      if (parsed) {
        pending = parsed;
        void drawNext();
      }
    }
  };

  ws.onerror = () => {
    if (!closed) onStatus("error", "VIDEO_WS_ERROR");
  };

  ws.onclose = () => {
    if (!closed) onStatus("error", "VIDEO_WS_CLOSED");
  };

  const unsubFallback = opts.legacyFallback === false ? undefined : teleop.onFallbackVideo(({ ts, jpegB64 }) => {
    if (closed) return;
    try {
      const bin = atob(jpegB64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      pending = { blob: new Blob([bytes], { type: "image/jpeg" }), ts };
      void drawNext();
    } catch {
      /* ignore */
    }
  });

  return {
    close: () => {
      closed = true;
      pending = null;
      unsubFallback?.();
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
    },
  };
}
