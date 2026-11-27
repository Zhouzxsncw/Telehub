export type EventTag = "cmd" | "state" | "sys" | "warn";

export type TelemetryEvent = {
  time: string;
  tag: EventTag;
  text: string;
};

export const TELEOP_EVENTS: TelemetryEvent[] = [
  { time: "16:24:31.208", tag: "cmd", text: "seq 1024 · base vx 0.20 · wz 0.00 · arm both Δz +0.03" },
  { time: "16:24:31.196", tag: "state", text: "lastCmd 1023 · 60Hz · estop false · 29 joints" },
  { time: "16:24:30.881", tag: "sys", text: "camera head_cam 已订阅 (local_render)" },
  { time: "16:24:30.774", tag: "sys", text: "控制令牌签发成功，剩余 4m52s" },
  { time: "16:24:30.662", tag: "warn", text: "视频延迟 88ms，超过建议阈值 80ms" },
  { time: "16:24:30.120", tag: "sys", text: "手柄 Xbox Wireless Controller 已连接" },
  { time: "16:24:29.998", tag: "sys", text: "会话 s_7f31 建立 · device sim-01 · operator demo" },
  { time: "16:24:29.642", tag: "cmd", text: "seq 1019 · base vx 0.18 · wz -0.02 · arm both Δz 0.00" },
  { time: "16:24:29.630", tag: "state", text: "lastCmd 1018 · 60Hz · estop false · battery 78%" },
  { time: "16:24:29.401", tag: "warn", text: "右臂接近关节限位 87%，速度档已自动降一档" },
  { time: "16:24:29.220", tag: "sys", text: "camera scene_cam 已订阅 (local_render)" },
  { time: "16:24:28.980", tag: "sys", text: "控制令牌已刷新 · 有效期 5m00s" },
];

export type RunStatus = "running" | "queued" | "done" | "failed";

export type Run = {
  id: string;
  name: string;
  mode: "仿真评测" | "真机评测";
  image: string;
  device: string;
  status: RunStatus;
  progress: number;
  episodesDone: number;
  episodesTotal: number;
  success: number | null;
  duration: string;
  note?: string;
};

export const RUNS: Run[] = [
  {
    id: "run_2f81",
    name: "g1-pick-v3",
    mode: "仿真评测",
    image: "build · base+code",
    device: "sim-01",
    status: "running",
    progress: 68,
    episodesDone: 34,
    episodesTotal: 50,
    success: 68,
    duration: "12m",
  },
  {
    id: "run_2f7e",
    name: "g1-pick-newworld",
    mode: "真机评测",
    image: "build · base+model",
    device: "real-g1-02",
    status: "queued",
    progress: 0,
    episodesDone: 0,
    episodesTotal: 20,
    success: null,
    duration: "—",
    note: "等待设备租约 · 前方 2 个",
  },
  {
    id: "run_2f80",
    name: "g1-nav-retail",
    mode: "仿真评测",
    image: "registry · g1nav:0.4",
    device: "sim-02",
    status: "done",
    progress: 100,
    episodesDone: 50,
    episodesTotal: 50,
    success: 82,
    duration: "21m",
  },
  {
    id: "run_2f7d",
    name: "g1-pick-v2",
    mode: "仿真评测",
    image: "build · base+code",
    device: "sim-01",
    status: "done",
    progress: 100,
    episodesDone: 50,
    episodesTotal: 50,
    success: 61,
    duration: "18m",
  },
  {
    id: "run_2f7c",
    name: "g1-place-sim",
    mode: "仿真评测",
    image: "build · base+code",
    device: "sim-03",
    status: "failed",
    progress: 6,
    episodesDone: 3,
    episodesTotal: 50,
    success: null,
    duration: "3m",
    note: "构建失败 · step 7/9",
  },
];

export type Episode = {
  index: number;
  ok: boolean;
  duration: string;
  reward: string;
  reason: string;
};

export const EPISODES: Episode[] = [
  { index: 34, ok: true, duration: "38.2s", reward: "12.31", reason: "—" },
  { index: 33, ok: false, duration: "41.0s", reward: "3.02", reason: "grasp_miss" },
  { index: 32, ok: true, duration: "35.7s", reward: "11.84", reason: "—" },
  { index: 31, ok: true, duration: "39.9s", reward: "12.02", reason: "—" },
  { index: 30, ok: false, duration: "60.0s", reward: "1.10", reason: "timeout" },
];

export type LogLine = {
  time: string;
  tag: EventTag;
  text: string;
};

export const RUN_LOGS: LogLine[] = [
  { time: "16:24:31", tag: "state", text: "ep 034 t=38.2 reward=12.31 success=true" },
  { time: "16:24:30", tag: "cmd", text: "ep 034 action chunk applied · 16 steps" },
  { time: "16:24:22", tag: "state", text: "ep 034 开始 · seed 3401 · scenario g1_pick_v3" },
  { time: "16:24:21", tag: "warn", text: "ep 033 t=41.0 reward=3.02 success=false (grasp_miss)" },
  { time: "16:22:40", tag: "sys", text: "media 已就绪 · scene 1920x1080 · head 1280x720" },
  { time: "16:22:33", tag: "sys", text: "bridge 连接 tongrobot 成功 · device sim-01" },
  { time: "16:22:31", tag: "sys", text: "容器启动 · GPU 1 · 镜像 g1-pick:run2f81" },
];

export type BaseImage = {
  tag: string;
  content: string;
  deps: string;
  size: string;
  channel: "stable" | "rc";
};

export const BASE_IMAGES: BaseImage[] = [
  {
    tag: "telehub/base:2026.11-cu124",
    content: "MuJoCo · ROS2 · bridge SDK",
    deps: "cu124 · py3.11",
    size: "6.8 GB",
    channel: "stable",
  },
  {
    tag: "telehub/base:2026.10-cu121",
    content: "MuJoCo · ROS2 · bridge SDK",
    deps: "cu121 · py3.10",
    size: "6.4 GB",
    channel: "stable",
  },
  {
    tag: "telehub/base:2026.12-rc1",
    content: "+ 双臂 IK 工具链",
    deps: "cu124 · py3.11",
    size: "7.1 GB",
    channel: "rc",
  },
];

export type Device = {
  id: string;
  model: string;
  kind: "仿真" | "真机";
  state: "空闲" | "占用" | "租约";
  holder: string;
};

export const DEVICES: Device[] = [
  { id: "sim-01", model: "G1 + Dex3-1", kind: "仿真", state: "占用", holder: "run_2f81" },
  { id: "sim-02", model: "G1 + Dex3-1", kind: "仿真", state: "空闲", holder: "—" },
  { id: "real-g1-02", model: "G1 + Dex3-1", kind: "真机", state: "租约", holder: "排队 2" },
];

export const TELEOP_SESSION = {
  id: "s_7f31",
  device: "sim-01",
  deviceModel: "G1 + Dex3-1",
  tokenLeft: "4m52s",
  recording: "00:42",
};

export type ComputePlan = {
  id: string;
  name: string;
  gpu: string;
  vram: string;
  pricePerHour: number;
  queue: number;
};

export const COMPUTE_PLANS: ComputePlan[] = [
  { id: "b-4090", name: "RTX 4090", gpu: "RTX 4090", vram: "24 GB", pricePerHour: 18, queue: 0 },
  { id: "b-a10", name: "A10", gpu: "A10", vram: "24 GB", pricePerHour: 12, queue: 0 },
  { id: "b-a100", name: "A100", gpu: "A100", vram: "80 GB", pricePerHour: 36, queue: 2 },
];

export type RealRobot = {
  id: string;
  model: string;
  scene: string;
  location: string;
  pricePerHour: number;
  queue: number;
};

export const REAL_ROBOTS: RealRobot[] = [
  {
    id: "real-g1-01",
    model: "G1 + Dex3-1",
    scene: "工位 A · 桌面抓取",
    location: "上海实验室",
    pricePerHour: 60,
    queue: 0,
  },
  {
    id: "real-g1-02",
    model: "G1 + Dex3-1",
    scene: "工位 B · 货架取放",
    location: "上海实验室",
    pricePerHour: 60,
    queue: 2,
  },
  {
    id: "real-g1-03",
    model: "G1 + Dex3-1",
    scene: "工位 C · 分拣线",
    location: "苏州实验室",
    pricePerHour: 75,
    queue: 0,
  },
];

export const RUNTIME_IMAGES = [
  {
    tag: "telehub/base:2026.11-cu124",
    note: "含 bridge SDK（内网）· 推荐",
  },
  {
    tag: "telehub/base:2026.10-cu121",
    note: "上一稳定版",
  },
];

export const RUNTIME_FEE_PER_HOUR = 5;
export const BILLING_MIN_MINUTES = 10;
export const WALLET_BALANCE = 1280;
