export type BuiltinPreset = {
  id: string;
  name: string;
  entry: string;
  xml: string;
  stats: {
    nbody: number;
    njnt: number;
    nq: number;
    ngeom: number;
    nmesh: number;
    nu: number;
  };
};

export const BUILTIN_SCENE: BuiltinPreset = {
  id: "builtin-scene",
  name: "内置场景 · 桌面",
  entry: "scene.xml",
  xml: `<mujoco model="telehub_scene">
  <compiler angle="radian"/>
  <option timestep="0.004" gravity="0 0 -9.81"/>
  <worldbody>
    <light pos="0.4 -0.4 2.2" dir="0 0 -1" diffuse="0.9 0.95 0.92"/>
    <geom name="floor" type="plane" size="3 3 0.05" rgba="0.8 0.86 0.83 1"/>
    <body name="table" pos="0 0 0.2">
      <geom type="box" size="0.45 0.45 0.2" rgba="0.66 0.73 0.69 1"/>
    </body>
    <body name="cube" pos="0.34 0.02 0.43">
      <freejoint/>
      <geom type="box" size="0.03 0.03 0.03" rgba="0.83 0.68 0.48 1"/>
    </body>
    <camera name="scene" pos="1.15 -1.05 0.95" xyaxes="0.68 0.73 0 -0.28 0.26 0.92" fovy="45"/>
  </worldbody>
</mujoco>`,
  stats: { nbody: 3, njnt: 1, nq: 7, ngeom: 3, nmesh: 0, nu: 0 },
};

export const BUILTIN_ROBOT: BuiltinPreset = {
  id: "builtin-robot",
  name: "内置机器人 · 桌面机械臂",
  entry: "robot.xml",
  xml: `<mujoco model="telehub_arm">
  <compiler angle="radian"/>
  <option timestep="0.004" gravity="0 0 -9.81"/>
  <worldbody>
    <body name="base" pos="0 0 0.45">
      <joint name="yaw" type="hinge" axis="0 0 1" range="-3 3" damping="3"/>
      <geom type="cylinder" size="0.11 0.05" rgba="0.44 0.57 0.52 1"/>
      <body name="upper" pos="0 0 0.07">
        <joint name="lift" type="hinge" axis="0 1 0" range="-1.5 1.5" damping="3"/>
        <geom type="capsule" fromto="0 0 0 0 0 0.26" size="0.035" rgba="0.6 0.72 0.67 1"/>
        <body name="fore" pos="0 0 0.26">
          <joint name="elbow" type="hinge" axis="0 1 0" range="-2.2 2.2" damping="3"/>
          <geom type="capsule" fromto="0 0 0 0.22 0 0" size="0.03" rgba="0.6 0.72 0.67 1"/>
          <body name="wrist" pos="0.22 0 0">
            <joint name="wrist" type="hinge" axis="0 1 0" range="-1.5 1.5" damping="2"/>
            <geom type="box" size="0.026 0.038 0.038" rgba="0.33 0.45 0.4 1"/>
            <body name="finger_l" pos="0.038 0.032 0">
              <joint name="finger_l" type="slide" axis="0 1 0" range="0 0.05" damping="4"/>
              <geom type="box" size="0.028 0.006 0.018" rgba="0.46 0.57 0.52 1"/>
            </body>
            <body name="finger_r" pos="0.038 -0.032 0">
              <joint name="finger_r" type="slide" axis="0 -1 0" range="0 0.05" damping="4"/>
              <geom type="box" size="0.028 0.006 0.018" rgba="0.46 0.57 0.52 1"/>
            </body>
          </body>
        </body>
      </body>
    </body>
  </worldbody>
  <actuator>
    <position joint="yaw" kp="60" ctrlrange="-3 3" dampratio="1"/>
    <position joint="lift" kp="60" ctrlrange="-1.5 1.5" dampratio="1"/>
    <position joint="elbow" kp="50" ctrlrange="-2.2 2.2" dampratio="1"/>
    <position joint="wrist" kp="30" ctrlrange="-1.5 1.5" dampratio="1"/>
    <position joint="finger_l" kp="20" ctrlrange="0 0.05" dampratio="1"/>
    <position joint="finger_r" kp="20" ctrlrange="0 0.05" dampratio="1"/>
  </actuator>
</mujoco>`,
  stats: { nbody: 7, njnt: 6, nq: 6, ngeom: 6, nmesh: 0, nu: 6 },
};

export const BUILTIN_COMBINED_STATS = {
  nbody: 9,
  njnt: 7,
  nq: 13,
  ngeom: 9,
  nmesh: 0,
  nu: 6,
};