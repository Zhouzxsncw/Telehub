import { isTarGzName, isZipName, unpackArchiveFile } from "@/lib/wasm-sim/archive";
import type { AssetFile } from "./engine";

const MAX_BYTES = 200 * 1024 * 1024;

export type ParsedAsset = { entry: string; files: AssetFile[] };

const EXTERNAL_REF = /<(?:include|mesh|texture|hfield|skin)[^>]*\bfile="([^"]+)"/g;

function checkExternalRefs(text: string, files: AssetFile[]) {
  const refs = [...text.matchAll(EXTERNAL_REF)].map((m) => m[1]);
  const missing = refs.filter((ref) => {
    if (/^[a-z]+:/i.test(ref) || ref.startsWith("/")) return false;
    return !files.some((f) => f.path === ref || f.path.endsWith("/" + ref));
  });
  if (missing.length > 0) {
    throw new Error(
      `缺少文件：${missing.slice(0, 3).join("、")}。` +
        "该 MJCF 引用了外部网格/贴图，请把 XML 与 assets/ 一起压缩成 .zip / .tar.gz 再上传。",
    );
  }
}

export async function parseSimFile(file: File): Promise<ParsedAsset> {
  if (file.size > MAX_BYTES) {
    throw new Error("文件超过 200MB，请拆分网格或压缩后重试");
  }

  const lower = file.name.toLowerCase();

  if (lower.endsWith(".xml")) {
    const text = await file.text();
    if (!/<mujoco/i.test(text)) {
      throw new Error("不是 MJCF 文件：缺少 <mujoco> 根节点");
    }
    checkExternalRefs(text, []);
    return {
      entry: file.name,
      files: [{ path: file.name, data: new TextEncoder().encode(text) }],
    };
  }

  if (isZipName(lower) || isTarGzName(lower)) {
    const entries = await unpackArchiveFile(file);
    const files: AssetFile[] = [];
    for (const [path, data] of Object.entries(entries)) {
      if (path.endsWith("/") || data.length === 0) continue;
      files.push({ path, data });
    }
    if (files.length === 0) {
      throw new Error("压缩包是空的");
    }

    const decoder = new TextDecoder();
    const candidates = files.filter((f) => f.path.toLowerCase().endsWith(".xml"));
    const valid = candidates.filter((f) => {
      const text = decoder.decode(f.data);
      return /<mujoco/i.test(text) && /<worldbody/i.test(text);
    });
    if (valid.length === 0) {
      throw new Error("压缩包里没有找到包含 <worldbody> 的 MJCF");
    }
    valid.sort(
      (a, b) => (a.path.split("/").length ?? 0) - (b.path.split("/").length ?? 0),
    );
    checkExternalRefs(decoder.decode(valid[0].data), files);
    return { entry: valid[0].path, files };
  }

  throw new Error("仅支持 .xml、.zip、.mjz、.tar.gz 或 .tgz（MJCF + 网格）");
}
