export type CameraSpec = {
  id: string;
  label: string;
  resolution: string;
  fps: number;
  primary?: boolean;
};

export const TELEOP_LAYOUT = {
  cameras: [
    {
      id: "head",
      label: "第一视角 · head_cam",
      resolution: "1280×720",
      fps: 30,
      primary: true,
    },
    {
      id: "scene",
      label: "第三视角 · scene_cam",
      resolution: "960×540",
      fps: 30,
    },
  ] as CameraSpec[],
  aside: ["telemetry", "control", "session"] as const,
};

export type AsideId = (typeof TELEOP_LAYOUT.aside)[number];
