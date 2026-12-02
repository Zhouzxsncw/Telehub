import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const g1Dir = join(root, "public", "sim-assets", "unitree_g1");
const outDir = join(root, "public", "assets", "g1");

const ROBOT_MJB = join(outDir, "g1_robot.v1.mjb");
const SCENE_MJB = join(outDir, "g1_scene.v1.mjb");

function composeG1SceneXml(sceneXml, robotXml) {
  // Extract top-level balanced XML tags from sceneXml and robotXml
  // matching lib/sim/compose.ts semantics for g1_scene.xml + g1_with_hands.xml.
  const extractBalancedTag = (xml, tag) => {
    const openRe = new RegExp(`<${tag}\\b[^>]*>`, "i");
    const m = openRe.exec(xml);
    if (!m) return { full: "", inner: "" };
    const start = m.index;
    const innerStart = start + m[0].length;
    if (m[0].endsWith("/>")) return { full: m[0], inner: "" };

    let depth = 1;
    const tagRe = new RegExp(`<(\\/?)${tag}\\b[^>]*>`, "gi");
    tagRe.lastIndex = innerStart;
    let next;
    while ((next = tagRe.exec(xml)) !== null) {
      if (next[1] === "/") {
        depth -= 1;
        if (depth === 0) {
          return {
            full: xml.slice(start, next.index + next[0].length),
            inner: xml.slice(innerStart, next.index),
          };
        }
      } else if (!next[0].endsWith("/>")) {
        depth += 1;
      }
    }
    return { full: "", inner: "" };
  };

  const compiler = extractBalancedTag(sceneXml, "compiler").full || `<compiler angle="radian"/>`;
  const option = extractBalancedTag(sceneXml, "option").full || `<option integrator="implicitfast"/>`;
  const visual = extractBalancedTag(sceneXml, "visual").full;

  const sceneAssets = extractBalancedTag(sceneXml, "asset").inner;
  // Robot XML uses meshdir="assets" on <compiler>, so prefix mesh file="..." with "assets/"
  const robotAssets = extractBalancedTag(robotXml, "asset").inner.replace(
    /file="([^"]+)"/g,
    (_, f) => `file="assets/${f}"`,
  );

  const robotDefaults = extractBalancedTag(robotXml, "default").full;
  const robotWorld = extractBalancedTag(robotXml, "worldbody").inner;
  const sceneWorld = extractBalancedTag(sceneXml, "worldbody").inner;
  const robotActuator = extractBalancedTag(robotXml, "actuator").full;
  const robotSensor = extractBalancedTag(robotXml, "sensor").full;
  const robotTendon = extractBalancedTag(robotXml, "tendon").full;
  const robotEquality = extractBalancedTag(robotXml, "equality").full;
  const robotContact = extractBalancedTag(robotXml, "contact").full;

  return [
    `<mujoco model="unitree_g1_scene_g1_29dof_with_hand_rev_1_0">`,
    compiler,
    option,
    visual,
    `<asset>`,
    sceneAssets,
    robotAssets,
    `</asset>`,
    robotDefaults,
    `<worldbody>`,
    robotWorld,
    sceneWorld,
    `</worldbody>`,
    robotActuator,
    robotSensor,
    robotTendon,
    robotEquality,
    robotContact,
    `</mujoco>`,
  ]
    .filter(Boolean)
    .join("\n");
}

async function main() {
  if (existsSync(ROBOT_MJB) && existsSync(SCENE_MJB)) {
    const robotOk = statSync(ROBOT_MJB).size > 0;
    const sceneOk = statSync(SCENE_MJB).size > 0;
    if (robotOk && sceneOk) {
      console.log("[build-mjb] .mjb assets already exist, skipping");
      return;
    }
  }

  const mujocoPkg = join(root, "node_modules", "@mujoco", "mujoco", "mujoco.js");
  if (!existsSync(mujocoPkg)) {
    console.error("[build-mjb] @mujoco/mujoco not found, run npm install first");
    process.exit(1);
  }

  const { default: loadMujoco } = await import(mujocoPkg);
  const mj = await loadMujoco();

  mkdirSync(outDir, { recursive: true });

  const assetsDir = join(g1Dir, "assets");
  const stlFiles = readdirSync(assetsDir)
    .filter((f) => f.toLowerCase().endsWith(".stl"))
    .map((f) => ({
      path: `assets/${f}`,
      data: new Uint8Array(readFileSync(join(assetsDir, f))),
    }));

  const robotXml = readFileSync(join(g1Dir, "g1_with_hands.xml"), "utf8");
  const sceneXml = readFileSync(join(g1Dir, "g1_scene.xml"), "utf8");

  const compileAndSave = (xmlStr, entryName, outPath) => {
    const vfs = new mj.MjVFS();
    vfs.addBuffer(entryName, new TextEncoder().encode(xmlStr));
    for (const f of stlFiles) {
      vfs.addBuffer(f.path, f.data);
    }
    const model = mj.MjModel.from_xml_path(entryName, vfs);
    const tmpPath = `/${entryName}.mjb`;
    mj.mj_saveModel(model, tmpPath, null);
    const mjbBytes = mj.FS.readFile(tmpPath);
    writeFileSync(outPath, mjbBytes);
    try {
      mj.FS.unlink(tmpPath);
    } catch {
      /* ignore */
    }
    model.delete();
    vfs.delete();
    console.log(
      `[build-mjb] saved ${outPath} (${(mjbBytes.length / 1024 / 1024).toFixed(2)} MB)`,
    );
  };

  compileAndSave(robotXml, "g1_with_hands.xml", ROBOT_MJB);
  const composedXml = composeG1SceneXml(sceneXml, robotXml);
  compileAndSave(composedXml, "g1_scene_composed.xml", SCENE_MJB);
}

main().catch((err) => {
  console.error("[build-mjb] failed:", err);
  process.exit(1);
});
