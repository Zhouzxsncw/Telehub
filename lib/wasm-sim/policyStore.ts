import { strFromU8 } from "fflate";
import { isTarGzName, isZipName, MAX_WASM_ARCHIVE_BYTES, unpackArchiveFile } from "./archive";
import { parseDeployConfig } from "./onnxPolicy";
import type { RobotModel } from "./protocol";

export type LocalOnnxPolicyRecord = {
  id: string;
  name: string;
  robotModel: RobotModel;
  sizeBytes: number;
  hasConfig: boolean;
  configText?: string;
  modelBytes: Uint8Array;
  createdAt: number;
};

const DB_NAME = "telehub-local-policies-v1";
const STORE = "policies";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("无法打开本地策略数据库"));
  });
}

async function contentId(bytes: Uint8Array, configText?: string): Promise<string> {
  const payload = configText ? new TextEncoder().encode(configText) : null;
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const buf = new Uint8Array(bytes.length + (payload?.length ?? 0));
    buf.set(bytes, 0);
    if (payload) buf.set(payload, bytes.length);
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  let h = 0x811c9dc5;
  const mix = (b: number) => {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  for (const b of bytes) mix(b);
  if (payload) for (const b of payload) mix(b);
  return `fnv_${h.toString(16)}_${bytes.length}`;
}

export async function listLocalPolicies(): Promise<LocalOnnxPolicyRecord[]> {
  if (typeof indexedDB === "undefined") return [];
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => {
      const rows = (req.result as LocalOnnxPolicyRecord[]) ?? [];
      rows.sort((a, b) => b.createdAt - a.createdAt);
      // 历史版本按上传时间发 id，同内容会堆重复记录；按内容特征去重并清掉旧副本
      const seen = new Set<string>();
      const stale: string[] = [];
      const unique = rows.filter((r) => {
        const key = `${r.name}|${r.sizeBytes}|${r.hasConfig}`;
        if (seen.has(key)) {
          stale.push(r.id);
          return false;
        }
        seen.add(key);
        return true;
      });
      if (stale.length) {
        const cleanup = db.transaction(STORE, "readwrite");
        for (const id of stale) cleanup.objectStore(STORE).delete(id);
      }
      resolve(unique);
    };
    req.onerror = () => reject(req.error ?? new Error("读取本地策略列表失败"));
  });
}

export async function parseLocalOnnxUpload(
  file: File,
  robotModel: RobotModel,
): Promise<LocalOnnxPolicyRecord> {
  if (file.size > MAX_WASM_ARCHIVE_BYTES) {
    throw new Error("本地 ONNX 策略文件最大支持 50 MiB。");
  }
  const lower = file.name.toLowerCase();
  let modelBytes: Uint8Array | null = null;
  let configText: string | undefined;
  let resolvedRobot: RobotModel = robotModel;

  if (lower.endsWith(".onnx")) {
    modelBytes = new Uint8Array(await file.arrayBuffer());
  } else if (isZipName(lower) || isTarGzName(lower)) {
    const extracted = await unpackArchiveFile(file);
    const cfgEntry = Object.keys(extracted).find((name) =>
      /(?:^|\/)(?:deploy|config)\.(?:ya?ml|json)$/i.test(name),
    );
    if (cfgEntry) {
      configText = strFromU8(extracted[cfgEntry]);
    }
    const parsedCfg = configText ? parseDeployConfig(configText) : null;
    if (
      parsedCfg?.robotType &&
      (["g1-full", "g1-body", "go2", "h1"] as string[]).includes(parsedCfg.robotType)
    ) {
      resolvedRobot = parsedCfg.robotType as RobotModel;
    }

    const preferredPolicy = parsedCfg?.policyFile?.replace(/^\.\//, "");
    const onnxEntry =
      (preferredPolicy && Object.hasOwn(extracted, preferredPolicy) ? preferredPolicy : undefined) ??
      Object.keys(extracted).find((name) => /\.onnx$/i.test(name));
    if (!onnxEntry) {
      const hasTorchWeight = Object.keys(extracted).some((name) =>
        /\.(?:pt|pth|ckpt|safetensors)$/i.test(name),
      );
      if (hasTorchWeight) {
        throw new Error(
          "检测到 PyTorch 权重（.pt/.pth/.safetensors），浏览器本地 WASM 沙盒仅支持 .onnx 推理。请前往「资产与策略 → 云端策略包」直接上传 .pt 在云端 GPU 运行，或在左侧「使用指南」复制 3 行脚本将 .pt 导出为 .onnx 后本地加载。",
        );
      }
      throw new Error("压缩包中未找到 .onnx 模型文件。");
    }
    modelBytes = extracted[onnxEntry];
  } else if (/\.(?:pt|pth|ckpt|safetensors)$/i.test(lower)) {
    throw new Error(
      "浏览器本地 WASM 沙盒仅支持 .onnx 格式（无法直接运行 PyTorch .pt/.pth 权重）。若要直接运行 .pt 格式 WBC/VLA，请打包为 .zip/.tar.gz 上传至「资产与策略 → 云端策略包」（云端 GPU 原生支持 .pt）；若需本地离线运行，请参考「使用指南」将 .pt 导出为 .onnx。",
    );
  } else {
    throw new Error("仅支持上传单个 .onnx 文件，或包含 .onnx + deploy.yaml 的 .zip / .tar.gz 包。");
  }

  const id = await contentId(modelBytes, configText);

  const record: LocalOnnxPolicyRecord = {
    id,
    name: file.name.replace(/\.(?:onnx|zip|mjz|tar\.gz|tgz)$/i, ""),
    robotModel: resolvedRobot,
    sizeBytes: modelBytes.byteLength,
    hasConfig: Boolean(configText),
    configText,
    modelBytes,
    createdAt: Date.now(),
  };

  await saveLocalPolicy(record);
  return record;
}

export async function saveLocalPolicy(record: LocalOnnxPolicyRecord): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("保存本地策略失败"));
  });
}

export async function deleteLocalPolicy(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("删除本地策略失败"));
  });
}
