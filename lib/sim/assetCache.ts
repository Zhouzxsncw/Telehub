const DEFAULT_CACHE_NAME = "mujoco-assets-v1";
const CACHE_PREFIX = "mujoco-assets-";

const inflight = new Map<string, Promise<ArrayBuffer>>();
let cleanupPromise: Promise<void> | null = null;

export type AssetProgressCallback = (loaded: number, total: number) => void;

function cleanupOldCaches(activeName: string): Promise<void> {
  if (typeof caches === "undefined") return Promise.resolve();
  if (!cleanupPromise) {
    cleanupPromise = caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== activeName)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => undefined)
      .catch(() => undefined);
  }
  return cleanupPromise;
}

export async function fetchWithCache(
  url: string,
  options?: {
    cacheName?: string;
    onProgress?: AssetProgressCallback;
  },
): Promise<ArrayBuffer> {
  const cacheName = options?.cacheName ?? DEFAULT_CACHE_NAME;
  const onProgress = options?.onProgress;

  const existing = inflight.get(url);
  if (existing) {
    const buf = await existing;
    onProgress?.(buf.byteLength, buf.byteLength);
    return buf;
  }

  const task = (async () => {
    const hasCacheApi = typeof caches !== "undefined";
    if (hasCacheApi) {
      void cleanupOldCaches(cacheName);
      try {
        const cache = await caches.open(cacheName);
        const hit = await cache.match(url);
        if (hit) {
          const buf = await hit.arrayBuffer();
          onProgress?.(buf.byteLength, buf.byteLength);
          return buf;
        }
      } catch {
        /* ignore cache read failure and fall back to network */
      }
    }

    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`资产下载失败：${url} (${res.status})`);
    }

    const contentType = res.headers.get("content-type") ?? "application/octet-stream";
    const total = Number(res.headers.get("content-length") || 0);
    let bytes: Uint8Array;

    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let loaded = 0;
      let lastReportMs = 0;
      let lastPct = -1;
      onProgress?.(0, total);
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loaded += value.byteLength;
          if (onProgress) {
            const now = performance.now();
            const pct = total > 0 ? Math.floor((loaded / total) * 100) : -1;
            if (pct !== lastPct || now - lastReportMs >= 120) {
              lastPct = pct;
              lastReportMs = now;
              onProgress(loaded, total || loaded);
            }
          }
        }
      }
      onProgress?.(loaded, total || loaded);
      bytes = new Uint8Array(loaded);
      let offset = 0;
      for (const c of chunks) {
        bytes.set(c, offset);
        offset += c.byteLength;
      }
    } else {
      const buf = await res.arrayBuffer();
      bytes = new Uint8Array(buf);
      onProgress?.(bytes.byteLength, bytes.byteLength);
    }

    if (hasCacheApi) {
      caches
        .open(cacheName)
        .then((cache) => {
          const copy = bytes.slice();
          return cache.put(
            url,
            new Response(copy.buffer, {
              status: 200,
              headers: {
                "Content-Type": contentType,
                "Content-Length": String(copy.byteLength),
              },
            }),
          );
        })
        .catch(() => undefined);
    }

    return bytes.buffer as ArrayBuffer;
  })();

  inflight.set(url, task);
  try {
    return await task;
  } finally {
    inflight.delete(url);
  }
}

let preloaded = false;

export function scheduleIdlePreload(): void {
  if (preloaded || typeof window === "undefined") return;
  preloaded = true;

  const run = () => {
    void fetchWithCache("/mujoco/mujoco.wasm").catch(() => undefined);
    void fetchWithCache("/assets/g1/g1_scene.v1.mjb").catch(() => undefined);
  };

  if ("requestIdleCallback" in window) {
    (window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback(
      run,
      { timeout: 3000 },
    );
  } else {
    setTimeout(run, 2000);
  }
}
