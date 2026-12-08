import { gunzipSync, strFromU8, unzipSync } from "fflate";

export const MAX_WASM_ARCHIVE_BYTES = 50 * 1024 * 1024; // 50 MiB
export const MAX_WASM_EXPANDED_BYTES = 128 * 1024 * 1024; // 128 MiB
export const MAX_WASM_ARCHIVE_FILES = 2048;

function sanitizeEntryName(raw: string): string {
  const normalized = raw.replace(/^\.\//, "").replace(/^\/+/, "");
  if (!normalized || normalized.endsWith("/")) return "";
  if (
    normalized === "__proto__" ||
    /[\\:\0]/.test(normalized) ||
    normalized.split("/").some((part) => !part || part === ".." || part === ".")
  ) {
    throw new Error(`无效的压缩包路径（禁止绝对路径或 ../ 越界）：${raw}`);
  }
  return normalized;
}

function readTarString(buf: Uint8Array, offset: number, length: number): string {
  let end = offset;
  const max = Math.min(buf.length, offset + length);
  while (end < max && buf[end] !== 0) end += 1;
  return strFromU8(buf.subarray(offset, end));
}

function parseTarOctal(buf: Uint8Array, offset: number, length: number): number {
  const str = readTarString(buf, offset, length).trim();
  if (!str) return 0;
  const val = parseInt(str, 8);
  if (!Number.isFinite(val) || val < 0) {
    throw new Error(`无效的 TAR 文件大小字段：${str}`);
  }
  return val;
}

function parsePaxPath(data: Uint8Array): string | null {
  const text = strFromU8(data);
  for (const line of text.split("\n")) {
    const idx = line.indexOf(" ");
    if (idx < 0) continue;
    const kv = line.slice(idx + 1);
    if (kv.startsWith("path=")) {
      return kv.slice(5);
    }
  }
  return null;
}

/**
 * 纯 JS USTAR / GNU LongName / PAX TAR 解析器（零额外依赖）
 */
export function untarBytes(tarBytes: Uint8Array): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  let offset = 0;
  let count = 0;
  let expanded = 0;
  let nextLongPath: string | null = null;

  while (offset + 512 <= tarBytes.length) {
    const header = tarBytes.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const rawName = readTarString(header, 0, 100);
    const size = parseTarOctal(header, 124, 12);
    const typeFlag = header[156];
    const prefix = readTarString(header, 345, 155);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tarBytes.length) {
      throw new Error("TAR 压缩包数据不完整或已损坏。");
    }

    const paddedSize = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedSize;

    // GNU LongLink ('L' = 76)
    if (typeFlag === 76) {
      nextLongPath = readTarString(tarBytes, dataStart, size).replace(/\0+$/, "");
      continue;
    }
    // PAX extended header ('x' = 120)
    if (typeFlag === 120) {
      const paxPath = parsePaxPath(tarBytes.subarray(dataStart, dataEnd));
      if (paxPath) nextLongPath = paxPath;
      continue;
    }
    // Regular file ('0' = 48 or '\0' = 0)
    if (typeFlag !== 48 && typeFlag !== 0) {
      nextLongPath = null;
      continue;
    }

    const fullName = nextLongPath ?? (prefix ? `${prefix}/${rawName}` : rawName);
    nextLongPath = null;

    const clean = sanitizeEntryName(fullName);
    if (!clean) continue;
    if (Object.hasOwn(files, clean)) {
      throw new Error(`压缩包内存在重复文件名：${clean}`);
    }
    expanded += size;
    if (++count > MAX_WASM_ARCHIVE_FILES || expanded > MAX_WASM_EXPANDED_BYTES) {
      throw new Error(
        `压缩包解包超限（最多 ${MAX_WASM_ARCHIVE_FILES} 个文件且解压总大小不超过 128 MiB）。`,
      );
    }
    files[clean] = tarBytes.slice(dataStart, dataEnd);
  }

  return files;
}

export function isTarGzName(filename: string): boolean {
  return /\.(?:tar\.gz|tgz)$/i.test(filename);
}

export function isZipName(filename: string): boolean {
  return /\.(?:zip|mjz)$/i.test(filename);
}

/**
 * 统一解包 .zip / .mjz / .tar.gz / .tgz（含 50MB 体积上限与路径越界校验）
 */
export async function unpackArchiveFile(file: File): Promise<Record<string, Uint8Array>> {
  if (file.size > MAX_WASM_ARCHIVE_BYTES) {
    throw new Error("为避免浏览器内存溢出，本地沙盒单包体积上限为 50 MiB。");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());

  if (isTarGzName(file.name)) {
    let tarBytes: Uint8Array;
    try {
      tarBytes = gunzipSync(bytes);
    } catch {
      throw new Error("无法解压 .tar.gz 文件，请确认是有效的 gzip 压缩归档。");
    }
    return untarBytes(tarBytes);
  }

  if (isZipName(file.name)) {
    let count = 0;
    let expanded = 0;
    const names = new Set<string>();
    const rawFiles = unzipSync(bytes, {
      filter: (entry) => {
        if (entry.name.endsWith("/")) return false;
        const clean = sanitizeEntryName(entry.name);
        if (!clean) return false;
        if (names.has(clean)) throw new Error(`资源名称重复：${clean}`);
        names.add(clean);
        expanded += entry.originalSize;
        if (++count > MAX_WASM_ARCHIVE_FILES || expanded > MAX_WASM_EXPANDED_BYTES) {
          throw new Error(
            `压缩包解包超限（最多 ${MAX_WASM_ARCHIVE_FILES} 个文件且解压总大小不超过 128 MiB）。`,
          );
        }
        return true;
      },
    });
    const out: Record<string, Uint8Array> = {};
    for (const [k, v] of Object.entries(rawFiles)) {
      const clean = sanitizeEntryName(k);
      if (clean) out[clean] = v;
    }
    return out;
  }

  throw new Error("不支持的压缩格式，请上传 .zip、.mjz、.tar.gz 或 .tgz 文件。");
}

/**
 * 校验 MJCF XML 中引用的 meshdir/texturedir/file 均为安全相对路径
 */
export function validateXmlAssetPaths(xmlText: string, filename = "scene.xml"): void {
  const attrRe = /\b(?:file|meshdir|texturedir)\s*=\s*"([^"]+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(xmlText)) !== null) {
    const val = match[1].trim();
    if (!val) continue;
    // Allow internal platform-rewritten /scene/mujoco/ paths only when already bundled
    if (val.startsWith("/scene/mujoco/")) continue;
    if (
      val.startsWith("/") ||
      /^[a-zA-Z]:[\\/]/.test(val) ||
      val.includes("\\") ||
      val.split("/").some((part) => part === "..")
    ) {
      throw new Error(
        `场景 ${filename} 包含非法资源路径 "${val}"：所有 mesh/texture 必须使用包内相对路径（禁止绝对路径或 ../ 越界）。`,
      );
    }
  }
}
