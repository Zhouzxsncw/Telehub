import { strFromU8, unzipSync } from "fflate";
import type { MainModule } from "@mujoco/mujoco";
import {
  isTarGzName,
  isZipName,
  MAX_WASM_ARCHIVE_BYTES,
  unpackArchiveFile,
  validateXmlAssetPaths,
} from "./archive";
import type { RobotModel, StoredScenePayload } from "./protocol";

export type SceneSource =
  | { xml: string; customRobot?: boolean }
  | { entry: string; files: Record<string, Uint8Array>; customRobot?: boolean };

async function bundledScene(robotModel: RobotModel) {
  const origin = typeof globalThis.location !== "undefined" ? globalThis.location.origin : "";
  const base = `${origin}/g1-scene/`;
  async function asset(path: string, cache: RequestCache) {
    const response = await fetch(base + path, { cache });
    if (!response.ok) throw new Error(`无法加载 ${path}（HTTP ${response.status}）`);
    return response;
  }
  const manifest = (await (await asset("packed-manifest.json", "no-cache")).json()) as {
    scene: string;
    archive: string;
    models: Record<string, { archive: string }>;
  };
  const { scene } = manifest;
  const archive =
    robotModel === "go2" || robotModel === "h1"
      ? manifest.models[robotModel].archive
      : manifest.archive;
  const files = unzipSync(new Uint8Array(await (await asset(archive, "force-cache")).arrayBuffer()));
  return { scene, files };
}

function isPureEnvironmentXml(xmlText: string): boolean {
  const hasActuator = /<actuator\b/i.test(xmlText);
  const hasFloatingBase = /name=["']floating_base_joint["']/i.test(xmlText);
  const includesPlatformG1 = /g1_29dof_with_hand\.xml|g1_29dof_fixed_fingers\.xml/i.test(xmlText);
  // Count non-free <joint> tags (movable objects like cups/boxes often use <freejoint/> or <joint type="free"/>)
  const nonFreeJoints = (xmlText.match(/<joint\b[^>]*>/gi) ?? []).filter(
    (tag) => !/\btype=["']free["']/i.test(tag),
  ).length;
  return !hasActuator && !hasFloatingBase && !includesPlatformG1 && nonFreeJoints < 3;
}

function extractTagInner(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi");
  const chunks: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    chunks.push(m[1]);
  }
  return chunks.join("\n");
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function joinMemfsPath(parts: string[]): string {
  const segs: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    for (const seg of part.replace(/\\/g, "/").split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") segs.pop();
      else segs.push(seg);
    }
  }
  return segs.join("/");
}

function extractCompilerDirs(envXml: string): {
  meshdir: string;
  texturedir: string;
  assetdir: string;
} {
  const m = envXml.match(/<compiler\b([^>]*)\/?>/i);
  const attrs = m?.[1] ?? "";
  const pick = (attr: string) => {
    const match = attrs.match(new RegExp(`\\b${attr}=["']([^"']*)["']`, "i"));
    return match ? match[1].trim() : "";
  };
  return {
    meshdir: pick("meshdir"),
    texturedir: pick("texturedir"),
    assetdir: pick("assetdir"),
  };
}

function rewriteUserAssetPaths(
  assetsXml: string,
  envEntryPath: string,
  envXml: string,
  userFiles?: Record<string, Uint8Array>,
): string {
  const lastSlash = envEntryPath.lastIndexOf("/");
  const envDir = lastSlash >= 0 ? envEntryPath.slice(0, lastSlash) : "";
  const { meshdir, texturedir, assetdir } = extractCompilerDirs(envXml);

  const resolveFile = (rawFile: string, subDir: string): string => {
    const trimmed = rawFile.trim();
    if (!trimmed || trimmed.startsWith("/") || /^[a-z]+:/i.test(trimmed)) return rawFile;
    const primary = joinMemfsPath([envDir, subDir || assetdir, trimmed]);
    if (!userFiles || Object.hasOwn(userFiles, primary)) {
      return `/scene/${primary}`;
    }
    const direct = joinMemfsPath([envDir, trimmed]);
    if (Object.hasOwn(userFiles, direct)) {
      return `/scene/${direct}`;
    }
    const byBasename = Object.keys(userFiles).find(
      (k) => k === trimmed || k.endsWith(`/${trimmed}`),
    );
    if (byBasename) {
      return `/scene/${byBasename}`;
    }
    return `/scene/${primary}`;
  };

  const rewriteTag = (
    xml: string,
    tagName: string,
    fileAttrs: string[],
    subDir: string,
  ): string => {
    const tagRe = new RegExp(`<${tagName}\\b[^>]*>`, "gi");
    return xml.replace(tagRe, (tag) => {
      let updated = tag;
      for (const attr of fileAttrs) {
        const attrRe = new RegExp(`(\\b${attr}=["'])([^"']+)(["'])`, "gi");
        updated = updated.replace(attrRe, (_all, pre, val, post) => `${pre}${resolveFile(val, subDir)}${post}`);
      }
      return updated;
    });
  };

  let out = assetsXml;
  out = rewriteTag(out, "mesh", ["file"], meshdir);
  out = rewriteTag(
    out,
    "texture",
    ["file", "fileup", "filedown", "fileleft", "fileright", "filefront", "fileback"],
    texturedir,
  );
  out = rewriteTag(out, "hfield", ["file"], assetdir);
  out = rewriteTag(out, "skin", ["file"], assetdir);
  return out;
}

function collectNamedElements(xml: string, tagNames: string[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const t of tagNames) map.set(t, new Set());
  const re = new RegExp(`<(${tagNames.join("|")})\\b[^>]*\\bname=["']([^"']+)["'][^>]*>`, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    map.get(m[1].toLowerCase())?.add(m[2]);
  }
  return map;
}

function stripNamedTag(xml: string, tagName: string, name: string): string {
  const esc = escapeRegExp(name);
  const selfClosing = new RegExp(
    `<${tagName}\\b[^>]*\\bname=["']${esc}["'][^>]*\\/\\s*>`,
    "gi",
  );
  const paired = new RegExp(
    `<${tagName}\\b[^>]*\\bname=["']${esc}["'][^>]*>[\\s\\S]*?<\\/${tagName}>`,
    "gi",
  );
  return xml.replace(selfClosing, "").replace(paired, "");
}

export function composePureEnvironmentWithPlatformRobot(
  baseSceneXml: string,
  envXml: string,
  robotModel: RobotModel,
  envEntryPath = "scene.xml",
  userFiles?: Record<string, Uint8Array>,
): string {
  const baseWithRobot =
    robotModel === "g1-body"
      ? baseSceneXml.replaceAll("g1_29dof_with_hand.xml", "g1_29dof_fixed_fingers.xml")
      : baseSceneXml;

  const rawExtraAssets = extractTagInner(envXml, "asset");
  const extraAssets = rawExtraAssets.trim()
    ? rewriteUserAssetPaths(rawExtraAssets, envEntryPath, envXml, userFiles)
    : "";
  const extraWorld = extractTagInner(envXml, "worldbody");
  let merged = baseWithRobot;

  if (extraAssets.trim()) {
    // 1. Strip skybox from base if user scene defines its own skybox
    if (/<texture\b[^>]*\btype=["']skybox["'][^>]*>/i.test(extraAssets)) {
      merged = merged.replace(/<texture\b[^>]*\btype=["']skybox["'][^>]*\/\s*>/gi, "");
    }
    // 2. Strip any base <texture>/<material>/<mesh>/<hfield> whose name collides with user assets
    const userAssetNames = collectNamedElements(extraAssets, [
      "texture",
      "material",
      "mesh",
      "hfield",
    ]);
    for (const [tag, names] of userAssetNames.entries()) {
      for (const name of names) {
        merged = stripNamedTag(merged, tag, name);
      }
    }

    if (/<\/asset>/i.test(merged)) {
      merged = merged.replace(/<\/asset>/i, `${extraAssets}\n</asset>`);
    } else {
      merged = merged.replace(/<\/mujoco>/i, `<asset>\n${extraAssets}\n</asset>\n</mujoco>`);
    }
  }

  if (extraWorld.trim()) {
    // 1. Strip default floor plane if user scene defines its own plane or floor geom
    const userHasFloor =
      /<geom\b[^>]*\btype=["']plane["']/i.test(extraWorld) ||
      /<geom\b[^>]*\bname=["']floor["']/i.test(extraWorld);
    if (userHasFloor) {
      merged = merged.replace(/<geom\b[^>]*\btype=["']plane["'][^>]*\/\s*>/gi, "");
      merged = stripNamedTag(merged, "geom", "floor");
    }
    // 2. Strip default base lights if user scene defines its own lights
    if (/<light\b/i.test(extraWorld)) {
      merged = merged.replace(/<light\b[^>]*\/\s*>/gi, "");
    }
    // 3. Strip any base <geom>/<site>/<camera> whose name collides with user worldbody
    const userWorldNames = collectNamedElements(extraWorld, ["geom", "site", "camera"]);
    for (const [tag, names] of userWorldNames.entries()) {
      for (const name of names) {
        merged = stripNamedTag(merged, tag, name);
      }
    }

    if (/<\/worldbody>/i.test(merged)) {
      merged = merged.replace(/<\/worldbody>/i, `${extraWorld}\n</worldbody>`);
    } else {
      merged = merged.replace(/<\/mujoco>/i, `<worldbody>\n${extraWorld}\n</worldbody>\n</mujoco>`);
    }
  }

  // 4. Preserve named <default class="..."> blocks & <contact>/<equality> from user environment
  const namedDefaults = envXml.match(/<default\s+class=["'][^"']+["'][^>]*>[\s\S]*?<\/default>/gi);
  if (namedDefaults?.length) {
    const snippet = namedDefaults.join("\n");
    if (/<\/default>/i.test(merged)) {
      merged = merged.replace(/<\/default>/i, `${snippet}\n</default>`);
    } else {
      merged = merged.replace(/<\/mujoco>/i, `<default>\n${snippet}\n</default>\n</mujoco>`);
    }
  }
  for (const section of ["contact", "equality"]) {
    const inner = extractTagInner(envXml, section);
    if (inner.trim()) {
      merged = merged.replace(/<\/mujoco>/i, `<${section}>\n${inner}\n</${section}>\n</mujoco>`);
    }
  }

  return merged;
}

function resolveArchiveEntry(files: Record<string, Uint8Array>): string {
  const metadata = files["scene.json"];
  const xmls = Object.keys(files).filter((name) => /\.xml$/i.test(name));
  const entry = metadata
    ? JSON.parse(strFromU8(metadata)).entry
    : files["scene.xml"]
      ? "scene.xml"
      : xmls.length === 1
        ? xmls[0]
        : "";
  if (typeof entry !== "string" || !/\.xml$/i.test(entry) || !Object.hasOwn(files, entry)) {
    throw new Error(
      "无法确定场景入口 XML：请在根目录放置 scene.xml、在 scene.json 中指定 entry，或确保包内仅包含 1 个 .xml 文件。",
    );
  }
  return entry;
}

export async function prepareScene(
  file: File | null,
  robotModel: RobotModel = "g1-full",
  storedScene?: StoredScenePayload | null,
): Promise<SceneSource> {
  if (storedScene && storedScene.files.length > 0) {
    const map: Record<string, Uint8Array> = {};
    for (const f of storedScene.files) {
      map[f.path.replace(/^\/+/, "")] = f.data;
    }
    const entry = storedScene.entry.replace(/^\/+/, "");
    if (!Object.hasOwn(map, entry)) {
      throw new Error(`资产库场景缺少入口文件：${entry}`);
    }
    const entryXml = strFromU8(map[entry]);
    validateXmlAssetPaths(entryXml, entry);
    if (isPureEnvironmentXml(entryXml)) {
      const { scene, files: robotFiles } = await bundledScene(robotModel);
      const merged = composePureEnvironmentWithPlatformRobot(
        strFromU8(robotFiles[scene]),
        entryXml,
        robotModel,
        entry,
        map,
      );
      const combined = { ...map, ...robotFiles, [scene]: new TextEncoder().encode(merged) };
      return { entry: scene, files: combined, customRobot: false };
    }
    const isCustomRobot = !/floating_base_joint/i.test(entryXml);
    return { entry, files: map, customRobot: isCustomRobot };
  }

  if (file && file.size > MAX_WASM_ARCHIVE_BYTES) {
    throw new Error("为避免浏览器内存溢出，场景包体积上限为 50 MiB。");
  }

  if (file && (isZipName(file.name) || isTarGzName(file.name))) {
    const files = await unpackArchiveFile(file);
    const entry = resolveArchiveEntry(files);
    delete files["scene.json"];

    const entryXml = strFromU8(files[entry]);
    for (const [name, bytes] of Object.entries(files)) {
      if (/\.xml$/i.test(name)) {
        validateXmlAssetPaths(strFromU8(bytes), name);
      }
    }

    // Pure environment archive -> auto-mount platform standard robot MJCF!
    if (isPureEnvironmentXml(entryXml)) {
      const { scene, files: robotFiles } = await bundledScene(robotModel);
      const merged = composePureEnvironmentWithPlatformRobot(
        strFromU8(robotFiles[scene]),
        entryXml,
        robotModel,
        entry,
        files,
      );
      const combined = { ...files, ...robotFiles, [scene]: new TextEncoder().encode(merged) };
      return { entry: scene, files: combined, customRobot: false };
    }

    if (robotModel === "go2" || robotModel === "h1") {
      const robotPaths = Object.keys(files).filter(
        (name) => name.split("/").pop() === "g1_29dof_with_hand.xml",
      );
      if (robotPaths.length) {
        const { files: bundled } = await bundledScene(robotModel);
        const model = strFromU8(bundled["mujoco/unitree_g1/g1_29dof_with_hand.xml"]).replace(
          /meshdir="[^"]*"/,
          `meshdir="/scene/mujoco/unitree_${robotModel}/assets"`,
        );
        for (const [name, bytes] of Object.entries(bundled)) {
          if (name.startsWith(`mujoco/unitree_${robotModel}/`)) files[name] = bytes;
        }
        for (const path of robotPaths) files[path] = new TextEncoder().encode(model);
      }
    }
    if (robotModel === "g1-body") {
      for (const name of Object.keys(files)) {
        if (name.split("/").pop() === "g1_29dof_with_hand.xml") {
          const xml = strFromU8(files[name]).replace(
            /<(joint|motor|jointpos|jointvel|jointactuatorfrc)\b[^>]*\bname="(?:left|right)_hand_[^"]*"[^>]*\/>/g,
            "",
          );
          files[name] = new TextEncoder().encode(xml);
        }
      }
    }
    const isCustomRobot =
      !/g1_29dof_with_hand\.xml|g1_29dof_fixed_fingers\.xml|floating_base_joint/i.test(entryXml);
    return { entry, files, customRobot: isCustomRobot };
  }

  if (file && !/\.xml$/i.test(file.name)) {
    throw new Error("请选择 MJCF .xml、.zip、.mjz、.tar.gz 或 .tgz 场景包。");
  }

  const xml = file ? await file.text() : null;
  if (xml !== null) {
    validateXmlAssetPaths(xml, file?.name ?? "scene.xml");
    if (isPureEnvironmentXml(xml)) {
      const { scene, files: robotFiles } = await bundledScene(robotModel);
      const merged = composePureEnvironmentWithPlatformRobot(
        strFromU8(robotFiles[scene]),
        xml,
        robotModel,
        file?.name ?? "scene.xml",
      );
      robotFiles[scene] = new TextEncoder().encode(merged);
      return { entry: scene, files: robotFiles, customRobot: false };
    }
    if (!/g1_29dof_with_hand\.xml/.test(xml)) {
      return { xml, customRobot: true };
    }
  }

  const { scene, files } = await bundledScene(robotModel);
  const modelXml = xml ?? strFromU8(files[scene]);
  files[scene] = new TextEncoder().encode(
    robotModel === "g1-body"
      ? modelXml.replaceAll("g1_29dof_with_hand.xml", "g1_29dof_fixed_fingers.xml")
      : modelXml,
  );
  return { entry: scene, files, customRobot: false };
}

export function compileScene(mj: MainModule, source: SceneSource) {
  if ("xml" in source) return mj.MjModel.from_xml_string(source.xml);

  // MEMFS accepts typed arrays directly, avoiding the per-byte Embind copy in MjVFS.addBuffer.
  const root = "/scene";
  const fs = mj.FS;
  try {
    fs.mkdir(root);
  } catch {
    /* ignore if already exists */
  }
  fs.mount(fs.filesystems.MEMFS, {}, root);
  try {
    for (const [name, bytes] of Object.entries(source.files)) {
      const path = `${root}/${name}`;
      const dir = path.slice(0, path.lastIndexOf("/"));
      if (dir && dir !== root) fs.mkdirTree(dir, 0o777);
      fs.writeFile(path, bytes, { canOwn: true });
    }
    return mj.MjModel.from_xml_path(`${root}/${source.entry}`);
  } finally {
    fs.unmount(root);
    fs.rmdir(root);
  }
}
