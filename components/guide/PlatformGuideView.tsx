"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { artifactsApi } from "@/lib/api/artifacts";

type SpecId = "local-policy" | "local-scene" | "cloud-policy" | "cloud-scene";

interface AdapterSpec {
  id: SpecId;
  shortTitle: string;
  targetPage: string;
  targetHref: string;
  uploadFormat: string;
  weightSupport: string;
  oneLiner: string;
  filename: string;
  aiDoc: string;
}

const ADAPTER_SPECS: AdapterSpec[] = [
  {
    id: "local-policy",
    shortTitle: "① 本地沙盒 · WBC 策略包",
    targetPage: "本地沙盒 (/m/sandbox)",
    targetHref: "/m/sandbox",
    uploadFormat: ".onnx 或 .zip / .tar.gz（≤ 50 MiB）",
    weightSupport: "仅 .onnx（.pt 需先导出；若直接跑 .pt 请看 ③ 云端策略包）",
    oneLiner: "浏览器离线 50Hz 运行。打包 policy.onnx + deploy.yaml，平台按 joint_names 自动双向重映射关节序。",
    filename: "telehub_local_wbc_adapter_prompt.md",
    aiDoc: `# 任务：将我的底层 WBC 策略适配并打包为 TeleHub 本地 WASM 沙盒可用包

请检查我当前项目的模型权重与训练配置文件，严格按照以下 TeleHub v2.1 契约完成转换与打包：

## 1. 目标产出（二选一）
- 推荐：\`my_local_wbc.tar.gz\`（或 \`.zip\`），总大小 **≤ 50 MiB**，根目录包含：
  - \`policy.onnx\`（必须，opset 17，单精度 float32，输入 \`obs\`、输出 \`actions\`）
  - \`deploy.yaml\`（必须，声明关节顺序与 PD 参数）
- 若仅传单个 \`.onnx\` 文件，则其关节顺序必须严格匹配 Unitree G1 29 轴硬件序，无法自动重映射。

## 2. 若源权重是 PyTorch \`.pt\` / \`.pth\`，请先导出 \`.onnx\`
\`\`\`python
import torch
policy = torch.jit.load("wbc.pt", map_location="cpu").eval()  # 或 nn.Module.load_state_dict(...)
dummy_obs = torch.zeros(1, OBS_DIM, dtype=torch.float32)      # 替换 OBS_DIM 为实际观测维度
torch.onnx.export(
    policy, dummy_obs, "policy.onnx",
    opset_version=17, input_names=["obs"], output_names=["actions"],
    dynamic_axes={"obs": {0: "batch"}, "actions": {0: "batch"}},
)
\`\`\`
> 提示：如果该 \`.pt\` 策略依赖复杂 PyTorch 算子不便转 ONNX，请改用「云端策略包 (BYOC)」直接上传 \`.pt\` 在云端 GPU 运行。

## 3. 生成 \`deploy.yaml\`（以下两套 Schema 任选其一，平台自动识别）

### Schema A（v2.1 精简格式 · 推荐，自动按关节名双向重映射）
\`\`\`yaml
robot_type: g1-full          # 可选: g1-full | g1-body | go2 | h1
policy_file: policy.onnx
control_dt: 0.02             # 控制周期 (s)，50Hz 填 0.02
action_scale: 0.25           # 标量或与 joint_names 等长的数组
history_length: 1            # 单帧填 1；5 帧历史填 5

# 严格按策略训练时的输入/输出关节顺序填写 MuJoCo 关节名（平台自动对齐重排）
joint_names: [left_hip_pitch_joint, left_hip_roll_joint, ...]
default_angles: [-0.1, 0.0, ...]   # 与 joint_names 等长 (rad)
kps: [100.0, 100.0, ...]           # 与 joint_names 等长
kds: [2.0, 2.0, ...]               # 与 joint_names 等长

# 按策略训练时的观测拼接顺序与缩放系数填写
obs_order:
  - { name: base_ang_vel,      scale: 0.25 }
  - { name: projected_gravity, scale: 1.0 }
  - { name: velocity_commands, scale: [2.0, 2.0, 0.25] }
  - { name: joint_pos_rel,     scale: 1.0 }
  - { name: joint_vel_rel,     scale: 0.05 }
  - { name: last_action,       scale: 1.0 }
\`\`\`

### Schema B（Unitree RL Lab 原生格式，直接兼容）
保留原有 \`joint_ids_map\`、\`default_joint_pos\`、\`stiffness\`、\`damping\`、\`step_dt\`、\`actions.JointPositionAction.scale/offset\`、\`observations.*.history_length\` 即可（注意勿在顶层加 \`joint_names\`）。

## 4. 校验与打包命令
1. 确认 \`policy.onnx\` 输入维度 == \`sum(obs_order) * history_length\`，输出维度 == \`len(joint_names)\`。
2. 打包：\`tar -czvf my_local_wbc.tar.gz policy.onnx deploy.yaml\`
3. 上传路径：网页左侧「本地沙盒」→「+ 上传 .onnx / .tar.gz」。`,
  },
  {
    id: "local-scene",
    shortTitle: "② 本地沙盒 · 场景 / 机器人包",
    targetPage: "本地沙盒 / 本地资产库",
    targetHref: "/m/sandbox",
    uploadFormat: ".zip / .mjz / .tar.gz / .tgz / .xml（≤ 50 MiB）",
    weightSupport: "MuJoCo MJCF (.xml) + STL / OBJ / PNG",
    oneLiner: "纯环境自动挂载标准 G1 并支持 robot_spawn 出生点；自包含异构本体自动禁用内置 G1 WBC。",
    filename: "telehub_local_scene_adapter_prompt.md",
    aiDoc: `# 任务：将我的 MuJoCo 场景或机器人模型打包为 TeleHub 本地 WASM 可用包

请检查并修复我当前项目中的 MJCF XML 与网格/纹理引用，严格满足以下 TeleHub v2.1 契约后打包：

## 1. 目标产出
- \`my_local_scene.tar.gz\`（或 \`.zip\` / \`.mjz\`），压缩包 **≤ 50 MiB**，解压总大小 **≤ 128 MiB**，文件数 **≤ 2048**。
- 目录示例：
\`\`\`text
my_local_scene.tar.gz
├── scene.xml           # 入口 XML
├── assets/             # .stl / .obj 网格
└── textures/           # .png 纹理
\`\`\`

## 2. 两类场景规则（请根据我的资产类型处理）
- **情况 A：纯环境场景（推荐，想用平台标准 G1 跑进去）**
  - XML 内**不要包含**机器人本体及 \`<actuator>\`；
  - 在 \`<worldbody>\` 中添加 \`<site name="robot_spawn" pos="0.0 0.0 0.80" size="0.02"/>\` 指定 G1 出生点；
  - 加载时平台会自动挂载标准 Unitree G1 29-DoF 并启用内置 50Hz ONNX 行走策略。
- **情况 B：完整自定义机器人本体**
  - XML 内包含机器人完整关节与 \`<actuator>\`，平台会加载做 3D/物理仿真预览，并自动禁用内置 G1 WBC。

## 3. 强约束校验（违反会被浏览器直接拦截）
1. **严禁绝对路径**：检查所有 \`<mesh file="...">\`、\`<texture file="...">\`、\`<include file="...">\` 及 \`meshdir\`/\`texturedir\`，绝不能出现 \`/home/...\`、\`/Users/...\`、\`C:\\...\`。
2. **严禁跨目录穿越**：绝不能出现 \`../\`。
3. **资源完整性**：确认 XML 引用的每一个 STL/OBJ/PNG 文件都在压缩包内存在且大小写一致。

## 4. 打包与上传
1. 打包：\`tar -czvf my_local_scene.tar.gz scene.xml assets/ textures/\`
2. 上传路径：网页左侧「资产与策略 → 本地 WASM 资产库」或「本地沙盒」内直接加载。`,
  },
  {
    id: "cloud-policy",
    shortTitle: "③ 云端策略包 · BYOC（VLA / .pt WBC）",
    targetPage: "资产与策略 → 云端策略包 (/m/assets)",
    targetHref: "/m/assets",
    uploadFormat: ".zip / .tar.gz / .tgz（超大权重请用云端开发容器）",
    weightSupport: "原生支持 .pt / .pth / .ckpt / .safetensors / .onnx / .engine",
    oneLiner: "4090 GPU 离线沙盒运行。实现 SDK 入口类即可直接跑 PyTorch .pt WBC 或 VLA，过两道门禁可上真机。",
    filename: "telehub_cloud_policy_adapter_prompt.md",
    aiDoc: `# 任务：将我的 VLA 或自定义 WBC（.pt / .onnx / .safetensors）适配并打包为 TeleHub 云端策略包

请根据我当前项目的模型代码与权重，严格按 TeleHub v2.1 BYOC 契约生成适配层 \`main.py\` 与 \`manifest.yaml\` 并完成打包：

## 1. 目标产出目录结构（支持 \`.tar.gz\` / \`.tgz\` / \`.zip\`）
\`\`\`text
my_cloud_policy.tar.gz
├── main.py                  # 必须：入口模块，定义继承平台 SDK 基类的策略类
├── manifest.yaml            # 必须：元信息与传给 on_init(config) 的参数
├── weights/                 # 原生支持 .pt / .pth / .ckpt / .safetensors / .onnx / .engine
│   └── model.pt
└── ...                      # 其他依赖的本地 Python 模块
\`\`\`
> 若权重超过 500 MB 或需要 \`pip install\` 额外依赖，请跳过打包，直接告知用户在「资产与策略 → 云端开发容器」的 \`/workspace\` 中放入同样结构的文件并点击「冻结版本并提交验证」。

## 2. 控制模式与必须实现的 Python 接口（\`tongrobot_vla_sdk\`）
在上传页选择以下 3 种模式之一，并在 \`main.py\` 实现对应基类（上传时填写 \`entrypoint: main:YourClassName\`）：

### 模式 A：\`vla_with_sonic\`（上层 VLA + 平台 SONIC 保平衡，推荐）
- 继承 \`TongRobotVLAPolicy\`，实现：
  - \`on_init(self, config: dict) -> None\`：容器预热时一次性加载权重到 GPU（禁止在 \`step()\` 里加载）。
  - \`reset(self) -> None\`：从手柄遥操热切入 VLA 时调用，清空历史帧/Action Chunk 缓存。
  - \`step(self, obs: VLAObservation, prompt: str) -> VLAAction\`（5~30 Hz）：
    - 返回 \`VLAAction(motion_token=float32[64], left_hand_joints=float32[7], right_hand_joints=float32[7])\`。

### 模式 B：\`custom_wbc\`（自定义全身底层 WBC，原生支持 PyTorch \`.pt\`！）
- 继承 \`TongRobotWBCPolicy\`，实现：
  - \`on_init(self, config: dict) -> None\` & \`reset(self) -> None\`
  - \`step(self, obs: VLAObservation, cmd_vel: tuple[float, float, float]) -> WBCAction\`（50 Hz）：
    - \`cmd_vel = (vx, vy, wz)\`
    - 返回 \`WBCAction(q_des=float32[29], kp=float32[29], kd=float32[29], left_hand_joints=None, right_hand_joints=None)\`。

### 模式 C：\`vla_with_custom_wbc\`（用户自研 VLA + 用户自研 WBC 联合栈）
- 在入口类中自行串联高层 VLA 与底层 WBC，遵循平台安全限位与单步推理延迟红线。

## 3. 严格锁定的观测字段与坐标系（切勿弄反！）
\`VLAObservation\` 字段：
- \`ts: float\`（秒）
- \`q_full: float32[29]\`、\`dq_full: float32[29]\`（rad / rad/s）
- \`left_hand_q: float32[7]\`、\`right_hand_q: float32[7]\`（Dex3-1 序：\`thumb_0, thumb_1, thumb_2, middle_0, middle_1, index_0, index_1\`）
- \`imu_quat: float32[4]\`：**\`[w, x, y, z]\`**（标量 w 在前！若原模型是 IsaacGym \`xyzw\` 必须在 \`step()\` 内重排）
- \`camera_4_rgb: uint8[H, W, 3]\`（第一人称头部 RGB 图像）

**Unitree G1 29 轴硬件序（索引 0..28）**：
\`0..5\`: \`left_hip_pitch, left_hip_roll, left_hip_yaw, left_knee, left_ankle_pitch, left_ankle_roll\`
\`6..11\`: \`right_hip_pitch, right_hip_roll, right_hip_yaw, right_knee, right_ankle_pitch, right_ankle_roll\`
\`12..14\`: \`waist_yaw, waist_roll, waist_pitch\`
\`15..21\`: \`left_shoulder_pitch, left_shoulder_roll, left_shoulder_yaw, left_elbow, left_wrist_roll, left_wrist_pitch, left_wrist_yaw\`
\`22..28\`: \`right_shoulder_pitch, right_shoulder_roll, right_shoulder_yaw, right_elbow, right_wrist_roll, right_wrist_pitch, right_wrist_yaw\`

## 4. B 端基础镜像说明（用户基于此构建自己的代码环境）
- **路线 2 官方开发者基础镜像**：\`mvp/g1-dev-base:1.0\`（1.03 GB · Python 3.11 + MuJoCo + TongRobot 桥/仿真 + \`tongrobot\` SDK + \`unitree_sdk2py\`）
- **注意**：\`mvp/g1-dev-base:1.0\` 为精简极速底座，**不预装 \`torch\` / \`onnxruntime\` / \`opencv-python\` / \`transformers\`**。请在「资产与策略 → 云端开发容器」基于 \`mvp/g1-dev-base:1.0\` 启动容器后，自行 \`pip install\` 您的策略所需依赖，最后点击「冻结版本并提交验证」自动产出包含您完整依赖环境的只读镜像（\`frozen_image_id\`）。
- 另注：B 端常驻的 \`mvp/b-edge:sonic-v1.2\`（39 GB）仅专用于路线 1 默认 SONIC 遥操，不用于路线 2 自定义策略。

## 5. 硬红线与验收门槛
1. **绝对离线（\`--network=none\`）**：禁止在代码里在线拉取 HuggingFace / URL，所有权重和 tokenizer 必须随包本地加载。
2. **输出合法性**：所有动作数组无 \`NaN\`/\`Inf\`、维度精确匹配、平均单步推理耗时 **≤ 200 ms**。
3. **打包与上传**：\`tar -czvf my_cloud_policy.tar.gz main.py manifest.yaml weights/\` → 上传至「资产与策略 → 云端策略包」→ 依次通过 **① 冒烟验签 (\`verified\`)** → **② 云端实验室云仿真 (\`sim_verified\`)** 即可解锁真机。`,
  },
  {
    id: "cloud-scene",
    shortTitle: "④ 云端仿真场景包 · BYOS",
    targetPage: "资产与策略 → 云端仿真场景 (/m/assets)",
    targetHref: "/m/assets",
    uploadFormat: ".zip / .tar.gz / .tgz",
    weightSupport: "纯环境 scene.xml + 网格/纹理（严禁含机器人本体）",
    oneLiner: "用于云端 MuJoCo 仿真评测环境（如桌面抓取）。不传或未选时，云端仿真默认加载平台标准空地。",
    filename: "telehub_cloud_scene_adapter_prompt.md",
    aiDoc: `# 任务：将我的任务环境打包为 TeleHub 云端仿真场景包（BYOS）

请将我当前项目的仿真环境资产整理并打包为符合 TeleHub v2.1 BYOS 契约的压缩包：

## 1. 目标产出
- \`my_cloud_scene.tar.gz\`（或 \`.zip\`），目录结构：
\`\`\`text
my_cloud_scene.tar.gz
├── scene.xml            # 纯环境 MJCF（桌椅、目标物体、地面、光照）
├── assets/              # STL / OBJ 网格
└── textures/            # PNG 纹理
\`\`\`

## 2. 必须遵守的 4 条红线
1. **严禁包含机器人本体**：删除任何机器人 XML、关节与 \`<actuator>\`。云端启动时 B 端会自动 \`<include>\` 平台锁定的标准 G1 机器人模型，确保动力学一致。
2. **建议标注出生点**：在 \`<worldbody>\` 中添加 \`<site name="robot_spawn" pos="0.0 0.0 0.80" size="0.02"/>\`。
3. **全相对路径、无软链**：禁止绝对路径（\`/home/...\`、\`C:\\...\`）、禁止 \`../\` 路径穿越、禁止符号链接（symlink）。
4. **仅作用于云仿真**：若不上传场景包，云端实验室默认使用平台标准空地场景。

## 3. 打包与上传
1. 打包：\`tar -czvf my_cloud_scene.tar.gz scene.xml assets/ textures/\`
2. 上传路径：网页左侧「资产与策略 → 云端仿真场景」→ 上传后即可在「冒烟验签」与「云端实验室 → 云端仿真」中下拉选用。`,
  },
];

const ALL_IN_ONE_DOC = ADAPTER_SPECS.map((s) => s.aiDoc).join("\n\n---\n\n");

function downloadMarkdown(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function resolveInitialSpec(tabParam: string | null): SpecId {
  if (tabParam === "local-policy" || tabParam === "local-wasm") return "local-policy";
  if (tabParam === "local-scene") return "local-scene";
  if (tabParam === "cloud-policy") return "cloud-policy";
  if (tabParam === "cloud-scene" || tabParam === "cloud-scene-dev") return "cloud-scene";
  return "local-policy";
}

export default function PlatformGuideView() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const activeId = resolveInitialSpec(searchParams.get("tab"));
  const activeSpec = ADAPTER_SPECS.find((s) => s.id === activeId) ?? ADAPTER_SPECS[0];

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string>("");

  const handleCopy = useCallback(async (key: string, text: string) => {
    setCopyError("");
    let ok = false;

    // 1. Modern Clipboard API (requires HTTPS or localhost)
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        ok = false;
      }
    }

    // 2. Fallback for LAN HTTP (e.g. http://10.x.x.x:3000) where navigator.clipboard is undefined
    if (!ok && typeof document !== "undefined") {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "0";
        ta.style.left = "-9999px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, text.length);
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }

    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } else {
      setCopyError("浏览器拦截了自动复制，请直接点击「下载 .md」或在下方代码框按 Ctrl+A / Ctrl+C 复制。");
    }
  }, []);

  const selectSpec = (id: SpecId) => {
    router.replace(`/m/guide?tab=${id}`, { scroll: false });
  };

  return (
    <div className="page" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Header */}
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>AI 适配契约与上传指南（v2.1）</h1>
          <p>
            选择下方要上传的资产类型 → <b>一键复制契约发给你的 AI（Cursor / Claude / ChatGPT）</b> → 按产出打包上传即可
          </p>
        </div>
        <div className="sp">
          <button
            type="button"
            className="btn"
            onClick={() => void handleCopy("all", ALL_IN_ONE_DOC)}
          >
            {copiedKey === "all" ? "已复制全套契约 ✓" : "一键复制全部 4 份给 AI"}
          </button>
          <a
            href={artifactsApi.sdkDownloadUrl()}
            download="tongrobot_vla_sdk.py"
            className="btn"
          >
            下载 SDK 模板
          </a>
        </div>
      </div>

      {/* 1-Line Workflow Strip */}
      {copyError && (
        <div
          style={{
            padding: "8px 12px",
            borderRadius: 10,
            background: "var(--warn-soft)",
            border: "1px solid var(--warn-line)",
            color: "var(--warn)",
            fontSize: 12,
          }}
        >
          {copyError}
        </div>
      )}
      <div
        style={{
          background: "var(--surface)",
          border: "1px solid var(--line)",
          borderRadius: 12,
          padding: "10px 14px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "8px 14px",
          fontSize: 12,
        }}
      >
        <span style={{ fontWeight: 600, color: "var(--accent-strong)" }}>使用流程：</span>
        <span><b>1.</b> 本地沙盒离线练手（可选）</span>
        <span style={{ color: "var(--muted)" }}>→</span>
        <span><b>2.</b> 按下方契约打包上传（或进「云端开发容器」在线写）</span>
        <span style={{ color: "var(--muted)" }}>→</span>
        <span><b>3.</b> 冒烟验签 <code className="mono">① verified</code> + 云仿真 <code className="mono">② sim_verified</code></span>
        <span style={{ color: "var(--muted)" }}>→</span>
        <span><b>4.</b> 工位调度台 1:1 上真机</span>
        <span
          style={{
            marginLeft: "auto",
            padding: "2px 8px",
            borderRadius: 999,
            background: "var(--ok-soft)",
            border: "1px solid var(--ok-line)",
            color: "var(--ok)",
            fontSize: 11,
            fontWeight: 500,
          }}
        >
          云端原生支持 .pt / .pth / .safetensors / .onnx；仅本地浏览器沙盒需 .onnx
        </span>
      </div>

      {/* 4 Upload Spec Selector Cards */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: 10,
        }}
      >
        {ADAPTER_SPECS.map((spec) => {
          const on = spec.id === activeSpec.id;
          return (
            <button
              key={spec.id}
              type="button"
              onClick={() => selectSpec(spec.id)}
              style={{
                textAlign: "left",
                padding: "12px 13px",
                borderRadius: 12,
                border: on ? "1.5px solid var(--accent)" : "1px solid var(--line)",
                background: on ? "var(--accent-soft)" : "var(--surface)",
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: 5,
                transition: "all 0.15s ease",
              }}
            >
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: on ? "var(--accent-strong)" : "var(--text)",
                }}
              >
                {spec.shortTitle}
              </div>
              <div className="mono" style={{ fontSize: 11, color: "var(--text-2)" }}>
                {spec.uploadFormat}
              </div>
              <div style={{ fontSize: 11.5, color: "var(--muted)", lineHeight: 1.45 }}>
                {spec.oneLiner}
              </div>
            </button>
          );
        })}
      </div>

      {/* Active AI-Ready Spec Panel */}
      <section
        style={{
          background: "var(--surface)",
          border: "1px solid var(--line)",
          borderRadius: 14,
          overflow: "hidden",
          boxShadow: "var(--shadow-sm)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Summary Bar */}
        <div
          style={{
            padding: "12px 16px",
            background: "var(--surface-2)",
            borderBottom: "1px solid var(--line)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <b style={{ fontSize: 14 }}>{activeSpec.shortTitle}</b>
              <span
                className="mono"
                style={{
                  fontSize: 11,
                  padding: "1px 8px",
                  borderRadius: 999,
                  background: "var(--info-soft)",
                  border: "1px solid var(--info-line)",
                  color: "var(--info)",
                }}
              >
                上传位置：{activeSpec.targetPage}
              </span>
            </div>
            <div style={{ fontSize: 12, color: "var(--text-2)" }}>
              <b>支持权重/格式：</b>
              {activeSpec.weightSupport}
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn primary"
              onClick={() => void handleCopy(activeSpec.id, activeSpec.aiDoc)}
            >
              {copiedKey === activeSpec.id ? "已复制，直接发给 AI 即可 ✓" : "一键复制此适配文档给 AI"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => downloadMarkdown(activeSpec.filename, activeSpec.aiDoc)}
            >
              下载 .md
            </button>
            <Link href={activeSpec.targetHref} className="btn">
              去上传 →
            </Link>
          </div>
        </div>

        {/* Raw AI-Ready Markdown Prompt */}
        <pre
          className="mono"
          style={{
            margin: 0,
            padding: "16px 18px",
            background: "#1c2421",
            color: "#e6efeb",
            fontSize: 12,
            lineHeight: 1.62,
            overflowX: "auto",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {activeSpec.aiDoc}
        </pre>
      </section>

      {/* Ultra-Compact Controls & Dev Container Footer Note */}
      <div
        style={{
          background: "var(--surface)",
          border: "1px solid var(--line)",
          borderRadius: 12,
          padding: "10px 14px",
          display: "flex",
          flexWrap: "wrap",
          gap: "6px 18px",
          fontSize: 11.5,
          color: "var(--text-2)",
        }}
      >
        <span>
          <b style={{ color: "var(--text)" }}>超大权重 / 自定义 pip 依赖：</b>
          无需本地打包，直接在「资产与策略 → 云端开发容器」内嵌 VS Code 开发后一键「冻结并验证」（30 分钟空闲自动休眠保盘）。
        </span>
        <span>
          <b style={{ color: "var(--text)" }}>通用操控：</b>
          <code className="mono">Shift / RT</code> 死人开关 ·{" "}
          <code className="mono">WASD / 左摇杆</code> 移动 ·{" "}
          <code className="mono">QE / 右摇杆</code> 转向 ·{" "}
          <code className="mono">方向键 / 十字键</code> 右臂 ·{" "}
          <code className="mono">Space / B</code> 挥手 ·{" "}
          <code className="mono">Esc / LB+RB</code> 物理急停
        </span>
      </div>
    </div>
  );
}
