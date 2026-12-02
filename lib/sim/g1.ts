import { fetchWithCache } from "./assetCache";
import type { SimAssetFiles } from "./engine";

// Unitree G1 (29 DoF) with Dex3-1 three-finger hands.
// Source: google-deepmind/mujoco_menagerie, unitree_g1
// (see LICENSE in public/sim-assets/unitree_g1).
export const G1_ROBOT_ID = "unitree-g1-dex3";
export const G1_ROBOT_NAME = "Unitree G1 + Dex3-1";
export const G1_ROBOT_ENTRY = "g1_with_hands.xml";
export const G1_ROBOT_STATS = {
  nbody: 45,
  njnt: 44,
  nq: 50,
  ngeom: 101,
  nmesh: 49,
  nu: 43,
};

export const G1_SCENE_ID = "g1-empty-scene";
export const G1_SCENE_NAME = "G1 场景 · 空旷地面";
export const G1_SCENE_ENTRY = "g1_scene.xml";
export const G1_SCENE_STATS = {
  nbody: 1,
  njnt: 0,
  nq: 0,
  ngeom: 1,
  nmesh: 0,
  nu: 0,
};

export const G1_SCENE_XML = `<mujoco model="unitree_g1_scene">
  <compiler angle="radian"/>
  <option integrator="implicitfast"/>

  <visual>
    <headlight diffuse="0.6 0.6 0.6" ambient="0.1 0.1 0.1" specular="0.9 0.9 0.9"/>
    <rgba haze="0.15 0.25 0.35 1"/>
    <global azimuth="140" elevation="-20"/>
  </visual>

  <asset>
    <texture type="skybox" builtin="gradient" rgb1="0.3 0.5 0.7" rgb2="0 0 0" width="512" height="3072"/>
    <texture type="2d" name="groundplane" builtin="checker" mark="edge" rgb1="0.2 0.3 0.4" rgb2="0.1 0.2 0.3"
      markrgb="0.8 0.8 0.8" width="300" height="300"/>
    <material name="groundplane" texture="groundplane" texuniform="true" texrepeat="5 5" reflectance="0.2"/>
  </asset>

  <worldbody>
    <light pos="1 0 3.5" dir="0 0 -1" directional="true"/>
    <geom name="floor" size="0 0 0.05" type="plane" material="groundplane"/>
  </worldbody>
</mujoco>`;

const BASE = "/sim-assets/unitree_g1";
const FILES: string[] = [
  "assets/head_link.STL",
  "assets/left_ankle_pitch_link.STL",
  "assets/left_ankle_roll_link.STL",
  "assets/left_elbow_link.STL",
  "assets/left_hand_index_0_link.STL",
  "assets/left_hand_index_1_link.STL",
  "assets/left_hand_middle_0_link.STL",
  "assets/left_hand_middle_1_link.STL",
  "assets/left_hand_palm_link.STL",
  "assets/left_hand_thumb_0_link.STL",
  "assets/left_hand_thumb_1_link.STL",
  "assets/left_hand_thumb_2_link.STL",
  "assets/left_hip_pitch_link.STL",
  "assets/left_hip_roll_link.STL",
  "assets/left_hip_yaw_link.STL",
  "assets/left_knee_link.STL",
  "assets/left_rubber_hand.STL",
  "assets/left_shoulder_pitch_link.STL",
  "assets/left_shoulder_roll_link.STL",
  "assets/left_shoulder_yaw_link.STL",
  "assets/left_wrist_pitch_link.STL",
  "assets/left_wrist_roll_link.STL",
  "assets/left_wrist_yaw_link.STL",
  "assets/logo_link.STL",
  "assets/pelvis.STL",
  "assets/pelvis_contour_link.STL",
  "assets/right_ankle_pitch_link.STL",
  "assets/right_ankle_roll_link.STL",
  "assets/right_elbow_link.STL",
  "assets/right_hand_index_0_link.STL",
  "assets/right_hand_index_1_link.STL",
  "assets/right_hand_middle_0_link.STL",
  "assets/right_hand_middle_1_link.STL",
  "assets/right_hand_palm_link.STL",
  "assets/right_hand_thumb_0_link.STL",
  "assets/right_hand_thumb_1_link.STL",
  "assets/right_hand_thumb_2_link.STL",
  "assets/right_hip_pitch_link.STL",
  "assets/right_hip_roll_link.STL",
  "assets/right_hip_yaw_link.STL",
  "assets/right_knee_link.STL",
  "assets/right_rubber_hand.STL",
  "assets/right_shoulder_pitch_link.STL",
  "assets/right_shoulder_roll_link.STL",
  "assets/right_shoulder_yaw_link.STL",
  "assets/right_wrist_pitch_link.STL",
  "assets/right_wrist_roll_link.STL",
  "assets/right_wrist_yaw_link.STL",
  "assets/torso_link_rev_1_0.STL",
  "assets/waist_roll_link_rev_1_0.STL",
  "assets/waist_yaw_link_rev_1_0.STL"
];

export const G1_ROBOT_MJB_URL = "/assets/g1/g1_robot.v1.mjb";
export const G1_SCENE_MJB_URL = "/assets/g1/g1_scene.v1.mjb";

export type LoadProgress = (loaded: number, total: number) => void;

export async function loadG1RobotMjb(onProgress?: LoadProgress): Promise<SimAssetFiles> {
  const buf = await fetchWithCache(G1_ROBOT_MJB_URL, { onProgress });
  return {
    entry: "g1_robot.v1.mjb",
    files: [],
    mjb: new Uint8Array(buf),
  };
}

export async function loadG1SceneMjb(onProgress?: LoadProgress): Promise<SimAssetFiles> {
  const buf = await fetchWithCache(G1_SCENE_MJB_URL, { onProgress });
  return {
    entry: "g1_scene.v1.mjb",
    files: [],
    mjb: new Uint8Array(buf),
  };
}

let cache: Promise<SimAssetFiles> | null = null;

export function loadG1RobotFiles(onProgress?: LoadProgress): Promise<SimAssetFiles> {
  const paths = [G1_ROBOT_ENTRY, ...FILES];
  if (cache) {
    onProgress?.(paths.length, paths.length);
    return cache;
  }
  onProgress?.(0, paths.length);
  let loaded = 0;
  cache = (async () => {
    const files = await Promise.all(
      paths.map(async (path) => {
        const res = await fetch(`${BASE}/${path}`);
        if (!res.ok) throw new Error(`G1 资产加载失败：${path} (${res.status})`);
        const data = new Uint8Array(await res.arrayBuffer());
        loaded += 1;
        onProgress?.(loaded, paths.length);
        return { path, data };
      }),
    );
    return { entry: G1_ROBOT_ENTRY, files };
  })().catch((err) => {
    cache = null;
    throw err;
  });
  return cache;
}
