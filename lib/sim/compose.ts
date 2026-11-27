import type { AssetFile, SimAssetFiles } from "./engine";

type Parsed = {
  root: Element;
  dir: string;
  meshdir: string;
  texturedir: string;
  angle: string;
  files: AssetFile[];
};

function entryText(files: SimAssetFiles): string {
  const entry = files.files.find((f) => f.path === files.entry);
  if (!entry) throw new Error(`资产缺少入口文件 ${files.entry}`);
  return new TextDecoder().decode(entry.data);
}

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i + 1) : "";
}

function joinPath(...parts: string[]): string {
  const out: string[] = [];
  for (const seg of parts.filter(Boolean).join("/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.join("/");
}

function resolveFile(dir: string, fileDir: string, file: string): string | null {
  if (file.startsWith("/") || /^[a-z]+:/i.test(file)) return null;
  return joinPath(dir, fileDir, file);
}

function parseAsset(files: SimAssetFiles): Parsed {
  if (typeof DOMParser === "undefined") {
    throw new Error("场景组合需要在浏览器中执行");
  }
  const doc = new DOMParser().parseFromString(entryText(files), "application/xml");
  if (doc.getElementsByTagName("parsererror").length) {
    throw new Error(`${files.entry} 不是合法 XML`);
  }
  const root = doc.documentElement;
  if (root.tagName !== "mujoco") {
    throw new Error(`${files.entry} 的根节点不是 <mujoco>`);
  }
  const compiler = root.querySelector(":scope > compiler");
  return {
    root,
    dir: dirOf(files.entry),
    meshdir: compiler?.getAttribute("meshdir") ?? "",
    texturedir: compiler?.getAttribute("texturedir") ?? "",
    angle: compiler?.getAttribute("angle") ?? "degree",
    files: files.files,
  };
}

function collectNames(root: Element): Set<string> {
  const names = new Set<string>();
  root.querySelectorAll("*").forEach((el) => {
    const name = el.getAttribute("name");
    if (name) names.add(name);
  });
  return names;
}

function collectDefaultClasses(root: Element): Set<string> {
  const classes = new Set<string>();
  root.querySelectorAll("default[class]").forEach((el) => {
    const cls = el.getAttribute("class");
    if (cls) classes.add(cls);
  });
  return classes;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Merge a scene MJCF with a robot MJCF into one model.
 * The robot is mounted at the world origin; scene props keep their placement.
 * Colliding object names are rejected instead of being renamed silently.
 */
export function composeSceneRobot(
  scene: SimAssetFiles,
  robot: SimAssetFiles,
): SimAssetFiles {
  const s = parseAsset(scene);
  const r = parseAsset(robot);

  if (s.angle !== r.angle) {
    throw new Error(
      `场景与机器人的 angle 单位不一致（${s.angle} / ${r.angle}），请统一后再组合`,
    );
  }

  const sceneNames = collectNames(s.root);
  const robotNames = collectNames(r.root);
  const collisions = [...robotNames].filter((n) => sceneNames.has(n));
  if (collisions.length > 0) {
    throw new Error(
      `场景与机器人存在同名对象：${collisions.slice(0, 6).join("、")}${collisions.length > 6 ? "…" : ""}`,
    );
  }

  const sDefaults = collectDefaultClasses(s.root);
  const rDefaults = [...collectDefaultClasses(r.root)].filter((c) => sDefaults.has(c));
  if (rDefaults.length > 0) {
    throw new Error(`场景与机器人存在同名 default class：${rDefaults.join("、")}`);
  }

  const doc = document.implementation.createDocument(null, "mujoco", null);
  const out = doc.documentElement;

  const sModel = s.root.getAttribute("model") ?? "scene";
  const rModel = r.root.getAttribute("model") ?? "robot";
  out.setAttribute("model", `${sModel}_${rModel}`);

  // Scene controls the physics and rendering options.
  for (const tag of ["compiler", "option", "size", "visual", "statistic"]) {
    const el = s.root.querySelector(`:scope > ${tag}`);
    if (!el) continue;
    const clone = doc.importNode(el, true) as Element;
    if (tag === "compiler") {
      clone.removeAttribute("meshdir");
      clone.removeAttribute("texturedir");
    }
    out.appendChild(clone);
  }

  const assetOut = doc.createElement("asset");
  const appendAssets = (
    root: Element,
    dir: string,
    meshdir: string,
    texturedir: string,
    files: AssetFile[],
  ) => {
    const asset = root.querySelector(":scope > asset");
    if (!asset) return;
    for (const child of Array.from(asset.children)) {
      const clone = doc.importNode(child, true) as Element;
      const file = clone.getAttribute("file");
      if (file) {
        const base = child.tagName === "texture" ? texturedir : meshdir;
        const resolved = resolveFile(dir, base, file);
        if (resolved) {
          if (!files.some((f) => f.path === resolved)) {
            throw new Error(`资产缺少文件 ${resolved}`);
          }
          clone.setAttribute("file", resolved);
        }
      }
      assetOut.appendChild(clone);
    }
  };
  appendAssets(s.root, s.dir, s.meshdir, s.texturedir, s.files);
  appendAssets(r.root, r.dir, r.meshdir, r.texturedir, r.files);
  if (assetOut.children.length > 0) out.appendChild(assetOut);

  for (const root of [s.root, r.root]) {
    const defaults = root.querySelector(":scope > default");
    if (defaults) out.appendChild(doc.importNode(defaults, true));
  }

  const worldOut = doc.createElement("worldbody");
  const rWorld = r.root.querySelector(":scope > worldbody");
  if (!rWorld) throw new Error("机器人资产缺少 <worldbody>");

  // Top-level bodies must stay top-level: MuJoCo only allows free joints there.
  for (const child of Array.from(rWorld.children)) {
    worldOut.appendChild(doc.importNode(child, true));
  }

  const sWorld = s.root.querySelector(":scope > worldbody");
  if (sWorld) {
    for (const child of Array.from(sWorld.children)) {
      worldOut.appendChild(doc.importNode(child, true));
    }
  }
  out.appendChild(worldOut);

  for (const tag of ["actuator", "sensor", "tendon", "equality", "contact"]) {
    const el = r.root.querySelector(`:scope > ${tag}`);
    if (el) out.appendChild(doc.importNode(el, true));
  }

  const xml = new XMLSerializer().serializeToString(doc);

  const files = new Map<string, AssetFile>();
  for (const file of s.files) files.set(file.path, file);
  for (const file of r.files) {
    const prev = files.get(file.path);
    if (prev) {
      if (!sameBytes(prev.data, file.data)) {
        throw new Error(`场景与机器人的文件路径冲突：${file.path}`);
      }
      continue;
    }
    files.set(file.path, file);
  }

  return {
    entry: "__composed__.xml",
    files: [
      { path: "__composed__.xml", data: new TextEncoder().encode(xml) },
      ...files.values(),
    ],
  };
}