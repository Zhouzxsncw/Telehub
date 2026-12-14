"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { devContainersApi } from "@/lib/api/devContainers";

const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MiB per HTTP PUT (constant low RAM, works for 20~100 GB+)
const MAX_RETRIES = 5;

const START_UPLOAD_SERVER_CMD =
  `python3 -c 'import os,urllib.request;open("/usr/local/bin/telehub","wb").write(urllib.request.urlopen(os.environ["TELEHUB_API_URL"]+"/api/sdk/telehub-cli").read())' && chmod +x /usr/local/bin/telehub && telehub upload-server --daemon`;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatEta(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "--";
  if (sec < 60) return `${Math.ceil(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.ceil(sec % 60);
  return `${m}m ${s}s`;
}

function isArchiveName(name: string): boolean {
  const low = name.toLowerCase();
  return low.endsWith(".tar.gz") || low.endsWith(".tgz") || low.endsWith(".tar") || low.endsWith(".zip");
}

export default function LargeFileUploader({
  containerId,
  onUploaded,
}: {
  containerId: string;
  onUploaded?: () => void;
}) {
  const [health, setHealth] = useState<{
    checked: boolean;
    ready: boolean;
    free_gb?: number;
    detail?: string;
  }>({ checked: false, ready: false });
  const [file, setFile] = useState<File | null>(null);
  const [targetPath, setTargetPath] = useState("");
  const [autoExtract, setAutoExtract] = useState(true);
  const [extractDest, setExtractDest] = useState(".");
  const [removeAfter, setRemoveAfter] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [uploadedBytes, setUploadedBytes] = useState(0);
  const [speedBps, setSpeedBps] = useState(0);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");
  const [copiedCmd, setCopiedCmd] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const checkHealth = useCallback(async () => {
    try {
      const h = await devContainersApi.uploadHealth(containerId);
      setHealth({ checked: true, ready: h.ready, free_gb: h.free_gb, detail: h.detail });
    } catch (err) {
      setHealth({
        checked: true,
        ready: false,
        detail: err instanceof Error ? err.message : "检测失败",
      });
    }
  }, [containerId]);

  useEffect(() => {
    void checkHealth();
    return () => {
      abortRef.current?.abort();
    };
  }, [checkHealth]);

  const handleCopyCmd = async () => {
    try {
      if (navigator.clipboard?.writeText && window.isSecureContext) {
        await navigator.clipboard.writeText(START_UPLOAD_SERVER_CMD);
      } else {
        const ta = document.createElement("textarea");
        ta.value = START_UPLOAD_SERVER_CMD;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleSelectFile = (f: File | null) => {
    setFile(f);
    setError("");
    setStatusMsg("");
    setUploadedBytes(0);
    if (f) {
      setTargetPath(f.name);
      setAutoExtract(isArchiveName(f.name));
      setExtractDest(".");
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setUploading(false);
    setStatusMsg("已暂停上传（断点已保留在容器 .part 文件中，下次点击「开始上传」自动从断点续传）。");
  };

  const handleUpload = async () => {
    if (!file) return;
    const cleanPath = targetPath.trim().replace(/^\/+/, "");
    if (!cleanPath) {
      setError("请填写目标保存路径（相对于 /workspace）");
      return;
    }

    setError("");
    setStatusMsg("正在检查容器断点状态…");
    setUploading(true);
    setSpeedBps(0);

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      let offset = 0;
      const st = await devContainersApi.uploadStat(containerId, cleanPath);
      if (st.part_size > 0 && st.part_size < file.size) {
        offset = st.part_size;
        setUploadedBytes(offset);
        setStatusMsg(`检测到上次未完成断点，正在从 ${formatBytes(offset)} 自动续传…`);
      } else {
        setUploadedBytes(0);
        setStatusMsg("正在分片流式上传（每片 16 MB，不经过 code-server WebSocket）…");
      }

      const startOffset = offset;
      const tStart = performance.now();

      while (offset < file.size) {
        if (ctrl.signal.aborted) {
          return;
        }
        const end = Math.min(file.size, offset + CHUNK_SIZE);
        const chunk = file.slice(offset, end);

        let lastErr: unknown = null;
        let chunkOk = false;
        for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
          if (ctrl.signal.aborted) return;
          try {
            const resp = await devContainersApi.uploadChunk(containerId, {
              path: cleanPath,
              offset,
              total: file.size,
              chunk,
              signal: ctrl.signal,
            });
            offset = resp.next_offset;
            chunkOk = true;
            break;
          } catch (err) {
            if (ctrl.signal.aborted) return;
            lastErr = err;
            setStatusMsg(
              `分片 @ ${formatBytes(offset)} 波动，第 ${attempt}/${MAX_RETRIES} 次重试中…`,
            );
            await new Promise((r) => setTimeout(r, Math.min(8000, attempt * 1500)));
          }
        }
        if (!chunkOk) {
          throw lastErr instanceof Error ? lastErr : new Error("分片上传失败");
        }

        setUploadedBytes(offset);
        const elapsedSec = Math.max(0.1, (performance.now() - tStart) / 1000);
        setSpeedBps((offset - startOffset) / elapsedSec);
      }

      setUploading(false);
      setStatusMsg(`✓ 上传完成：/workspace/${cleanPath} (${formatBytes(file.size)})`);

      if (autoExtract && isArchiveName(cleanPath)) {
        setExtracting(true);
        setStatusMsg(`上传完成，正在容器内解压 /workspace/${cleanPath} → /workspace/${extractDest || "."}（18 GB 压缩包约需 2~5 分钟）…`);
        const ext = await devContainersApi.uploadExtract(containerId, {
          path: cleanPath,
          dest: extractDest.trim() || ".",
          remove_after: removeAfter,
        });
        setExtracting(false);
        setStatusMsg(
          `✅ 上传并解压完成！共解压 ${ext.extracted_files} 个文件至 /workspace/${ext.dest}（耗时 ${ext.elapsed_s}s）${ext.removed_archive ? "，原压缩包已自动删除" : ""}。`,
        );
      }

      onUploaded?.();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setUploading(false);
      setExtracting(false);
      setError(err instanceof Error ? err.message : "上传失败");
    } finally {
      abortRef.current = null;
    }
  };

  const pct = file && file.size > 0 ? Math.min(100, (uploadedBytes / file.size) * 100) : 0;
  const etaSec = file && speedBps > 0 ? (file.size - uploadedBytes) / speedBps : 0;

  return (
    <div
      style={{
        padding: 12,
        borderBottom: "1px solid var(--line)",
        background: "#f8fafc",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div style={{ fontSize: 12.5, fontWeight: 600 }}>
          20 GB+ 高速分片流式上传（16 MB/片 · 断点续传 · 绕过 code-server 内存限制）
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className={`pill ${health.ready ? "ok" : "warn"}`} style={{ fontSize: 11 }}>
            <span className="dot" />
            {health.ready
              ? `接收服务在线 · 剩余 ${health.free_gb ?? "?"} GB`
              : health.checked
                ? "接收服务未启动"
                : "检测中…"}
          </span>
          <button
            type="button"
            className="btn"
            style={{ height: 24, fontSize: 11 }}
            onClick={() => void checkHealth()}
          >
            重新检测
          </button>
        </div>
      </div>

      {!health.ready && health.checked && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 8,
            background: "#fffbeb",
            border: "1px solid #fde68a",
            fontSize: 11.5,
            color: "#92400e",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <div>
            <b>首次使用请先在下方 IDE 终端粘贴运行这 1 行命令启动接收服务（后台常驻，只需一次）：</b>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <code
              className="mono"
              style={{
                flex: 1,
                minWidth: 260,
                padding: "5px 8px",
                borderRadius: 6,
                background: "#1c2421",
                color: "#e6efeb",
                fontSize: 11,
                wordBreak: "break-all",
              }}
            >
              {START_UPLOAD_SERVER_CMD}
            </code>
            <button type="button" className="btn" style={{ height: 26, fontSize: 11 }} onClick={() => void handleCopyCmd()}>
              {copiedCmd ? "已复制 ✓" : "复制命令"}
            </button>
          </div>
        </div>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: 10,
          alignItems: "end",
        }}
      >
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
          <span>选择本地大文件（如 18 GB `3pkg_dev_live.tar.gz` 或权重）</span>
          <input
            type="file"
            className="input"
            disabled={uploading || extracting}
            onChange={(e) => handleSelectFile(e.target.files?.[0] ?? null)}
          />
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
          <span>容器内保存路径（相对于 `/workspace/`）</span>
          <input
            className="input mono"
            value={targetPath}
            disabled={uploading || extracting}
            onChange={(e) => setTargetPath(e.target.value)}
            placeholder="例如 3pkg_dev_live.tar.gz 或 models/pick/model.safetensors"
          />
        </label>

        {file && isArchiveName(targetPath || file.name) && (
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
            <span>自动解压目标目录（相对于 `/workspace/`）</span>
            <input
              className="input mono"
              value={extractDest}
              disabled={uploading || extracting || !autoExtract}
              onChange={(e) => setExtractDest(e.target.value)}
              placeholder=". 表示直接解压到 /workspace"
            />
          </label>
        )}

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {!uploading ? (
            <button
              type="button"
              className="btn primary block"
              style={{ height: 34 }}
              disabled={!file || !health.ready || extracting}
              onClick={() => void handleUpload()}
            >
              {extracting ? "正在容器内解压…" : "开始流式上传"}
            </button>
          ) : (
            <button type="button" className="btn danger block" style={{ height: 34 }} onClick={handleCancel}>
              暂停（保留断点）
            </button>
          )}
        </div>
      </div>

      {file && isArchiveName(targetPath || file.name) && (
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={autoExtract}
              disabled={uploading || extracting}
              onChange={(e) => setAutoExtract(e.target.checked)}
            />
            <span>上传完成后自动解压到 `/workspace/{extractDest || "."}`</span>
          </label>
          {autoExtract && (
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={removeAfter}
                disabled={uploading || extracting}
                onChange={(e) => setRemoveAfter(e.target.checked)}
              />
              <span>解压完成后自动删除原压缩包（节省磁盘）</span>
            </label>
          )}
        </div>
      )}

      {file && (uploading || extracting || uploadedBytes > 0) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          <div
            style={{
              height: 8,
              borderRadius: 999,
              background: "var(--surface-3)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${pct.toFixed(1)}%`,
                height: "100%",
                background: "var(--accent)",
                transition: "width 0.2s ease",
              }}
            />
          </div>
          <div className="mono" style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--text-2)" }}>
            <span>
              {formatBytes(uploadedBytes)} / {formatBytes(file.size)} ({pct.toFixed(1)}%)
            </span>
            <span>
              {uploading ? `${formatBytes(speedBps)}/s · 预计剩余 ${formatEta(etaSec)}` : extracting ? "解压中…" : "完成"}
            </span>
          </div>
        </div>
      )}

      {statusMsg && (
        <div style={{ fontSize: 12, color: "#15803d", background: "#ecfdf5", border: "1px solid #86efac", borderRadius: 8, padding: "6px 10px" }}>
          {statusMsg}
        </div>
      )}
      {error && <div className="asset-error">{error}</div>}
    </div>
  );
}
